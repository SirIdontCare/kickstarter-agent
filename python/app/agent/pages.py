"""CZYTANIE STRON (narzędzie czytaj_strone): pobiera stronę i zamienia ją na zwykły tekst.
Bez płatnych API: zwykłe zapytanie HTTP. Odpowiednik web/agent/pages.ts (te same pola i komunikaty).

Bezpieczeństwo (nie usuwaj):
- tylko http i https na zwykłych portach (80, 443), bez loginu i hasła w adresie;
- tylko internet: adresy wewnętrzne (localhost, sieć lokalna, metadane serwera 169.254.169.254)
  odrzucamy przy KAŻDYM połączeniu, także po przekierowaniu. Adres IP sprawdzamy w chwili łączenia
  (_InternetOnly niżej), więc nie oszuka nas nazwa, która raz wskazuje internet, a raz serwer w środku;
- najwyżej 10 s, 2 MB i 3 przekierowania; model w kwarantannie dostaje najwyżej PAGE_MAX_CHARS znaków;
- strona bez tekstu (treść z JavaScriptu) idzie do prawdziwej przeglądarki (browser.py),
  która też łączy się z internetem tylko przez fetch_safe niżej;
- agent nigdy nie widzi surowej strony: czyta ją model w kwarantannie (quarantine.py).

Łączymy się przez httpcore (biblioteka, na której stoi httpx), bo pozwala podmienić sposób łączenia.
"""

import asyncio
import ipaddress
import logging
import re
import socket
import zlib
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin

import anyio
import httpcore
import httpx

from .sources import teraz

logger = logging.getLogger(__name__)

PAGE_MAX_CHARS = 12_000
"""Najwięcej znaków tekstu strony, które dostaje model w kwarantannie (quarantine.py)."""
MIN_TEXT_CHARS = 200
"""Strona z mniejszą ilością tekstu idzie do przeglądarki: pewnie pokazuje treść przez JavaScript."""
PAGE_MAX_LINKS = 15
"""Najwięcej linków ze strony w wyniku."""
TIMEOUT_S = 10.0
MAX_BYTES = 2_000_000
MAX_REDIRECTS = 3
TEXT_TYPES = ("text/html", "application/xhtml+xml", "text/plain")

PAGE_ERRORS = {
    "adres": "To nie jest poprawny adres strony. Podaj adres w rodzaju https://example.com.",
    "login": "Nie otwieram adresów z loginem i hasłem.",
    "port": "Otwieram tylko zwykłe adresy stron (porty 80 i 443).",
    "wewnetrzny": "Ten adres prowadzi do sieci wewnętrznej, a nie do internetu: nie otwieram go.",
    "przekierowania": "Strona przekierowuje za wiele razy.",
    "brakOdpowiedzi": "Strona nie odpowiada. Sprawdź adres albo spróbuj później.",
}

HEADERS = [
    (b"User-Agent", b"agent-z-kursu/2.0 (projekt edukacyjny)"),
    (b"Accept", b"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1"),
    (b"Accept-Language", b"pl,en;q=0.8"),
    (b"Accept-Encoding", b"gzip, deflate"),
]


class PageError(Exception):
    """Błąd z gotowym komunikatem dla użytkownika."""


def _blad(komunikat: str) -> dict[str, Any]:
    return {"blad": komunikat, "pobrano": teraz()}


# ---------- Adresy wewnętrzne ----------

_NAT64 = ipaddress.ip_network("64:ff9b::/96")


def is_public_address(address: str) -> bool:
    """True, gdy adres IP należy do internetu (a nie do sieci lokalnej, serwera albo zakresów specjalnych)."""
    try:
        ip = ipaddress.ip_address(address.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped:  # ::ffff:127.0.0.1 to w praktyce adres IPv4
            ip = ip.ipv4_mapped
        elif ip in _NAT64:
            return False
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def check_url(raw: str) -> httpx.URL | str:
    """Sprawdza adres przed połączeniem. Zwraca adres albo komunikat błędu."""
    text = raw.strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*:", text, re.IGNORECASE):
        text = f"https://{text}"  # „example.com/cennik” → https://
    try:
        url = httpx.URL(text)
    except (httpx.InvalidURL, ValueError):
        return PAGE_ERRORS["adres"]
    if url.scheme not in ("http", "https") or not url.host:
        return PAGE_ERRORS["adres"]
    if url.userinfo:
        return PAGE_ERRORS["login"]
    if url.port not in (None, 80, 443):
        return PAGE_ERRORS["port"]
    host = url.host
    is_ip = _is_ip(host)
    if "." not in host and not is_ip:
        return PAGE_ERRORS["wewnetrzny"]  # „localhost”, „intranet”
    if is_ip and not is_public_address(host):
        return PAGE_ERRORS["wewnetrzny"]  # adres IP nie przechodzi przez DNS
    return url.copy_with(fragment=None)


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


class _InternetOnly(httpcore.AsyncNetworkBackend):
    """Zamiast zwykłego łączenia: rozwiązuje nazwę, odrzuca adresy wewnętrzne i łączy się
    z adresem, który właśnie sprawdziliśmy (TLS i nagłówek Host dalej używają nazwy strony)."""

    def __init__(self) -> None:
        self._inner = httpcore.AnyIOBackend()

    async def connect_tcp(self, host: str, port: int, timeout: float | None = None, local_address: str | None = None, socket_options: Any = None) -> httpcore.AsyncNetworkStream:
        infos = await anyio.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        addresses = [str(info[4][0]) for info in infos]
        if not addresses or not all(is_public_address(address) for address in addresses):
            raise PageError(PAGE_ERRORS["wewnetrzny"])
        return await self._inner.connect_tcp(addresses[0], port, timeout=timeout, local_address=local_address, socket_options=socket_options)

    async def connect_unix_socket(self, path: str, timeout: float | None = None, socket_options: Any = None) -> httpcore.AsyncNetworkStream:
        raise PageError(PAGE_ERRORS["wewnetrzny"])

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


# ---------- Pobieranie ----------


def internet_only_pool() -> httpcore.AsyncConnectionPool:
    """Pula połączeń, która łączy się tylko z internetem (_InternetOnly)."""
    return httpcore.AsyncConnectionPool(network_backend=_InternetOnly(), ssl_context=httpx.create_ssl_context())


async def fetch_safe(
    pool: httpcore.AsyncConnectionPool, url: httpx.URL, any_type: bool = False
) -> tuple[int, str | None, str, bytes]:
    """Jedno zapytanie GET bez podążania za przekierowaniem: status, adres przekierowania, typ treści i treść
    (najwyżej MAX_BYTES po rozpakowaniu). any_type=False: treść tylko stron z tekstem; True: każdy plik (browser.py)."""
    timeouts = {"connect": TIMEOUT_S, "read": TIMEOUT_S, "write": TIMEOUT_S, "pool": TIMEOUT_S}
    async with pool.stream("GET", str(url), headers=HEADERS, extensions={"timeout": timeouts}) as response:
        headers = {key.decode("latin-1").lower(): value.decode("latin-1") for key, value in response.headers}
        status = response.status
        content_type = headers.get("content-type", "").lower()
        location = headers.get("location")
        wanted = any_type or content_type.startswith(TEXT_TYPES)
        if 300 <= status < 400 or (not any_type and status >= 400) or not wanted:
            return status, location, content_type, b""
        encoding = headers.get("content-encoding", "").lower()
        # 32 + 15: zlib sam rozpozna gzip albo deflate. Limit liczymy po rozpakowaniu:
        # mały plik gzip może rozpakować się do gigabajtów.
        unpack = zlib.decompressobj(32 + 15) if encoding in ("gzip", "deflate") else None
        body = bytearray()
        async for chunk in response.aiter_stream():
            data = unpack.decompress(chunk, MAX_BYTES - len(body)) if unpack else chunk[: MAX_BYTES - len(body)]
            body.extend(data)
            if len(body) >= MAX_BYTES:
                break
        return status, location, content_type, bytes(body)


def _decode(body: bytes, content_type: str) -> str:
    """Tekst z bajtów: kodowanie z nagłówka albo z <meta charset>, domyślnie UTF-8."""
    from_header = re.search(r"charset=[\"']?([\w-]+)", content_type)
    from_meta = re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", body[:2048], re.IGNORECASE)
    charset = from_header.group(1) if from_header else from_meta.group(1).decode("ascii") if from_meta else "utf-8"
    try:
        return body.decode(charset, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


# ---------- HTML → tekst ----------

SKIP_TAGS = {"head", "title", "nav", "aside", "form", "dialog", "math", "object", "script", "style", "noscript", "template", "svg", "iframe", "canvas", "select", "button"}
"""Elementy, których tekst pomijamy razem z całym wnętrzem: menu, formularze, skrypty, rzeczy niewidoczne."""
SKIP_ROLES = {"navigation", "menu", "menubar", "search", "banner", "contentinfo", "complementary", "dialog"}
SKIP_CLASSES = re.compile(r"\b(dropdown|cookies?|consent)\b|(^|[\s_-])lang([\s_-]|$)")
"""Rozwijane menu, wybór języka, baner zgody na ciasteczka (po klasie albo id; samo „menu” zostaje, bo bywa kartą dań)."""
BLOCK_TAGS = set(
    "p div section article main header footer h1 h2 h3 h4 h5 h6 ul ol table tr blockquote pre dl dt dd figure figcaption details summary address".split()
)
VOID_TAGS = set("area base br col embed hr img input link meta source track wbr".split())


class _PageParser(HTMLParser):
    """Przechodzi po znacznikach: zbiera tytuł, opis, linki i tekst, który widzi człowiek.
    Gdy strona ma <main> (albo <article>), tekst bierzemy tylko z nich; inaczej całość bez nagłówka i stopki."""

    def __init__(self, base: httpx.URL, scope_tag: str | None) -> None:
        super().__init__(convert_charrefs=True)
        self.base = str(base)
        self.scope_tag = scope_tag
        self.scope_depth = 0
        self.skip_tag: str | None = None
        self.skip_depth = 0
        self.in_title = False
        self.title: list[str] = []
        self.description = ""
        self.out: list[str] = []
        self.links: list[dict[str, str]] = []
        self._seen: set[str] = set()
        self._link: tuple[str, list[str]] | None = None
        self.in_body = False

    def in_scope(self) -> bool:
        return self.scope_tag is None or self.scope_depth > 0

    def _skipped(self, tag: str, attrs: dict[str, str]) -> bool:
        if tag in SKIP_TAGS:
            return True
        if self.scope_tag is None and tag in ("header", "footer"):
            return True
        if "hidden" in attrs or attrs.get("aria-hidden") == "true" or attrs.get("role", "") in SKIP_ROLES:
            return True
        return bool(SKIP_CLASSES.search(f"{attrs.get('class', '')} {attrs.get('id', '')}"))

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key.lower(): (value or "").lower() for key, value in attrs}
        if tag == "title" and not self.title and self.skip_tag in (None, "head"):
            self.in_title = True  # tylko <title> strony, nie podpisy grafik SVG w treści
        if tag == "meta" and values.get("name") == "description":
            raw = dict(attrs).get("content") or ""
            self.description = raw.strip()
        if tag == "body":
            self.in_body = True
            if self.skip_tag == "head":  # strona bez </head>: treść zaczyna się na <body>
                self.skip_tag, self.skip_depth = None, 0
        if tag == "a" and self.in_body:
            self._link = (dict(attrs).get("href") or "", [])
        if tag in VOID_TAGS:
            if tag in ("br", "hr") and not self.skip_tag and self.in_scope():
                self.out.append("\n")
            return
        if self.skip_tag:
            if tag == self.skip_tag:
                self.skip_depth += 1
            return
        if tag == self.scope_tag:
            self.scope_depth += 1
        if self._skipped(tag, values):
            self.skip_tag, self.skip_depth = tag, 1
            return
        if not self.in_scope():
            return
        if tag == "li":
            self.out.append("\n• ")
        elif tag in BLOCK_TAGS:
            self.out.append("\n")
        else:
            self.out.append(" ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("br", "hr") and not self.skip_tag and self.in_scope():
            self.out.append("\n")
        elif tag == "meta":
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self.in_title = False
        if tag == "a" and self._link is not None:
            self._add_link(*self._link)
            self._link = None
        if self.skip_tag:
            if tag == self.skip_tag:
                self.skip_depth -= 1
                if self.skip_depth == 0:
                    self.skip_tag = None
            return
        if tag == self.scope_tag:
            self.scope_depth = max(0, self.scope_depth - 1)
        if not self.in_scope():
            return
        if tag in ("td", "th"):
            self.out.append(" | ")
        elif tag in BLOCK_TAGS:
            self.out.append("\n")
        else:
            self.out.append(" ")

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title.append(data)
        if self._link is not None:
            self._link[1].append(data)
        if not self.skip_tag and self.in_scope() and self.in_body:
            self.out.append(data)

    def _add_link(self, href: str, parts: list[str]) -> None:
        tekst = re.sub(r"\s+", " ", "".join(parts)).strip()[:80]
        href = href.strip()
        if len(self.links) >= PAGE_MAX_LINKS or not href or href.startswith("#") or not tekst:
            return
        try:
            target = httpx.URL(urljoin(self.base, href)).copy_with(fragment=None)
        except (httpx.InvalidURL, ValueError):
            return
        if target.scheme not in ("http", "https") or str(target) in self._seen or str(target) == self.base:
            return
        self._seen.add(str(target))
        self.links.append({"tekst": tekst, "adres": str(target)[:300]})


def _clean_text(text: str) -> str:
    lines = [line.strip() for line in re.sub(r"[ \t\f\v ]+", " ", text).split("\n")]
    kept = [line for index, line in enumerate(lines) if line or (index > 0 and lines[index - 1])]
    return "\n".join(kept).strip()


def html_to_page(html: str, base: httpx.URL) -> dict[str, Any]:
    """Zamienia HTML na tytuł, opis, czytelny tekst i listę linków."""
    source = re.sub(r"<!--[\s\S]*?-->", " ", html)
    scope = "main" if re.search(r"<main\b", source, re.I) else "article" if re.search(r"<article\b", source, re.I) else None
    if not re.search(r"<body\b", source, re.I):
        source = f"<body>{source}</body>"  # fragment HTML bez <body>
    parser = _PageParser(base, scope)
    parser.feed(source)
    parser.close()
    return {
        "tytul": re.sub(r"\s+", " ", "".join(parser.title)).strip(),
        "opisStrony": parser.description,
        "tekst": _clean_text("".join(parser.out)),
        "linki": parser.links,
    }


# ---------- Narzędzie ----------


def build_page(text: str, content_type: str, url: httpx.URL) -> dict[str, Any]:
    """Wynik narzędzia z pobranego tekstu: HTML albo zwykły tekst, ucięty do PAGE_MAX_CHARS."""
    if content_type.startswith("text/plain"):
        page: dict[str, Any] = {"tytul": "", "opisStrony": "", "tekst": text.strip(), "linki": []}
    else:
        page = html_to_page(text, url)
    skrocono = len(page["tekst"]) > PAGE_MAX_CHARS
    tekst = f"{page['tekst'][:PAGE_MAX_CHARS].rstrip()}…" if skrocono else page["tekst"]
    nazwa = f"„{page['tytul']}”" if page["tytul"] else url.host
    opis = (
        f"Strona {nazwa}: {len(tekst)} znaków tekstu{' (początek strony)' if skrocono else ''}."
        if tekst
        else f"Na stronie {nazwa} nie ma tekstu do przeczytania (może pokazuje treść dopiero przez JavaScript)."
    )
    return {
        "adres": str(url),
        "tytul": page["tytul"],
        "opisStrony": page["opisStrony"],
        "tekst": tekst,
        "skrocono": skrocono,
        "linki": page["linki"],
        "opis": opis,
        "zrodlo": str(url),
        "pobrano": teraz(),
    }


async def pobierz_strone(adres: str) -> dict[str, Any]:
    """Pobiera stronę i zwraca jej tekst albo {"blad": ...}. Nie rzuca wyjątków."""
    checked = check_url(adres)
    if isinstance(checked, str):
        return _blad(checked)
    url = checked
    try:
        async with asyncio.timeout(TIMEOUT_S):
            async with internet_only_pool() as pool:
                for redirects in range(MAX_REDIRECTS + 1):
                    status, location, content_type, body = await fetch_safe(pool, url)
                    if 300 <= status < 400 and location:
                        if redirects >= MAX_REDIRECTS:
                            return _blad(PAGE_ERRORS["przekierowania"])
                        following = check_url(urljoin(str(url), location))
                        if isinstance(following, str):
                            return _blad(following)
                        url = following
                        continue
                    if status in (404, 410):
                        return _blad("Nie ma takiej strony (błąd 404).")
                    if status in (401, 403):
                        return _blad(f"Strona nie pozwala automatom na odczyt (błąd {status}).")
                    if status >= 400:
                        return _blad(f"Strona odpowiedziała błędem {status}.")
                    if not content_type.startswith(TEXT_TYPES):
                        kind = content_type.split(";")[0] or "nieznany"
                        return _blad(f"Pod tym adresem jest plik ({kind}), a nie strona z tekstem: nie umiem go przeczytać.")
                    page = build_page(_decode(body, content_type), content_type, url)
                    break
                else:
                    return _blad(PAGE_ERRORS["przekierowania"])
    except PageError as error:
        return _blad(str(error))
    except Exception as error:  # noqa: BLE001 (narzędzie nigdy nie „wywala” agenta)
        if isinstance(error.__cause__ or error.__context__, PageError):
            return _blad(PAGE_ERRORS["wewnetrzny"])
        logger.warning("czytaj_strone: %s %s", url, error)
        return _blad(PAGE_ERRORS["brakOdpowiedzi"])
    if len(page["tekst"]) >= MIN_TEXT_CHARS or "html" not in content_type:
        return page
    # Mało tekstu: strona pewnie buduje treść JavaScriptem. Próbujemy w przeglądarce (gdy jest).
    from .browser import render_page  # tutaj, bo browser.py korzysta z tego modułu

    rendered = await render_page(url)
    if rendered is None:
        return page
    full = build_page(rendered[0], "text/html", rendered[1])
    return full if len(full["tekst"]) > len(page["tekst"]) else page

