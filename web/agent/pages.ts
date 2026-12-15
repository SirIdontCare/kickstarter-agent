import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import zlib from "node:zlib";
import { renderPage } from "./browser";
import { teraz, type Blad } from "./sources";

// ============================================================
// CZYTANIE STRON (narzędzie czytaj_strone): pobiera stronę i zamienia ją na zwykły tekst.
// Bez bibliotek i bez płatnych API: zwykłe zapytanie HTTP. Wersja Python: python/app/agent/pages.py.
//
// Bezpieczeństwo (nie usuwaj):
// - tylko http i https na zwykłych portach (80, 443), bez loginu i hasła w adresie;
// - tylko internet: adresy wewnętrzne (localhost, sieć lokalna, metadane serwera 169.254.169.254)
//   odrzucamy przy KAŻDYM połączeniu, także po przekierowaniu. Adres IP sprawdzamy w chwili łączenia,
//   więc nie oszuka nas nazwa, która raz wskazuje internet, a raz serwer w środku;
// - najwyżej 10 s, 2 MB i 3 przekierowania; model w kwarantannie dostaje najwyżej PAGE_MAX_CHARS znaków;
// - strona bez tekstu (treść z JavaScriptu) idzie do prawdziwej przeglądarki (agent/browser.ts),
//   która też łączy się z internetem tylko przez fetchSafe niżej;
// - agent nigdy nie widzi surowej strony: czyta ją model w kwarantannie (agent/quarantine.ts).
// ============================================================

/** Najwięcej znaków tekstu strony, które dostaje model w kwarantannie (agent/quarantine.ts). */
export const PAGE_MAX_CHARS = 12_000;
/** Strona z mniejszą ilością tekstu idzie do przeglądarki: pewnie pokazuje treść przez JavaScript. */
export const MIN_TEXT_CHARS = 200;
/** Najwięcej linków ze strony w wyniku. */
export const PAGE_MAX_LINKS = 15;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 3;
const TEXT_TYPES = ["text/html", "application/xhtml+xml", "text/plain"];

export type Link = { tekst: string; adres: string };

export type Strona = {
  adres: string;
  tytul: string;
  /** Opis, który strona podaje o sobie (meta description). */
  opisStrony: string;
  tekst: string;
  /** true, gdy tekst był dłuższy niż PAGE_MAX_CHARS i został ucięty. */
  skrocono: boolean;
  linki: Link[];
  opis: string;
  zrodlo: string;
  pobrano: string;
};

export const PAGE_ERRORS = {
  adres: "To nie jest poprawny adres strony. Podaj adres w rodzaju https://example.com.",
  login: "Nie otwieram adresów z loginem i hasłem.",
  port: "Otwieram tylko zwykłe adresy stron (porty 80 i 443).",
  wewnetrzny: "Ten adres prowadzi do sieci wewnętrznej, a nie do internetu: nie otwieram go.",
  przekierowania: "Strona przekierowuje za wiele razy.",
  brakOdpowiedzi: "Strona nie odpowiada. Sprawdź adres albo spróbuj później.",
} as const;

class PageError extends Error {}

// ---------- Adresy wewnętrzne ----------

const internal = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  internal.addSubnet(net, prefix, "ipv4");
}
// Adresy IPv4 zapisane jako IPv6 (::ffff:127.0.0.1) BlockList sprawdza regułami IPv4 powyżej.
// Nie dodawaj reguły ::ffff:0:0/96: BlockList dopasowałby do niej KAŻDY adres IPv4.
for (const [net, prefix] of [
  ["::", 127], // :: i ::1
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  internal.addSubnet(net, prefix, "ipv6");
}

/** true, gdy adres IP należy do internetu (a nie do sieci lokalnej, serwera albo zakresów specjalnych). */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !internal.check(address, "ipv4");
  if (family === 6) return !internal.check(address, "ipv6");
  return false;
}

/** Zamiast zwykłego DNS: rozwiązuje nazwę i odrzuca połączenie, gdy któryś adres jest wewnętrzny. */
function safeLookup(
  hostname: string,
  options: { all?: boolean; family?: number | string },
  callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { all: true, family: typeof options.family === "number" ? options.family : 0 }, (error, addresses) => {
    if (error) return callback(error, "");
    if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
      return callback(new PageError(PAGE_ERRORS.wewnetrzny), "");
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** Sprawdza adres przed połączeniem. Zwraca URL albo komunikat błędu. */
export function checkUrl(raw: string): URL | string {
  let text = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`; // „example.com/cennik” → https://
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return PAGE_ERRORS.adres;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return PAGE_ERRORS.adres;
  if (url.username || url.password) return PAGE_ERRORS.login;
  if (url.port && url.port !== "80" && url.port !== "443") return PAGE_ERRORS.port;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host.includes(".") && !isIP(host)) return PAGE_ERRORS.wewnetrzny; // „localhost”, „intranet”
  if (isIP(host) && !isPublicAddress(host)) return PAGE_ERRORS.wewnetrzny; // adres IP nie przechodzi przez DNS
  url.hash = "";
  return url;
}

// ---------- Pobieranie ----------

export type SafeResponse = { status: number; location: string | null; contentType: string; body: Buffer };

/**
 * Jedno zapytanie GET tylko do internetu (safeLookup), bez podążania za przekierowaniem.
 * anyType = false: treść tylko stron z tekstem; true: każdy plik (dla przeglądarki w agent/browser.ts).
 */
export function fetchSafe(url: URL, signal: AbortSignal, anyType = false): Promise<SafeResponse> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.get(
      url,
      {
        lookup: safeLookup as never,
        signal,
        headers: {
          "User-Agent": "agent-z-kursu/2.0 (projekt edukacyjny)", // w nagłówkach tylko znaki ASCII
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
          "Accept-Language": "pl,en;q=0.8",
          "Accept-Encoding": "gzip, deflate, br",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const contentType = String(response.headers["content-type"] ?? "").toLowerCase();
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        const wanted = anyType || TEXT_TYPES.some((type) => contentType.startsWith(type));
        if ((status >= 300 && status < 400) || (!anyType && status >= 400) || !wanted) {
          response.resume(); // treści nie potrzebujemy
          return resolve({ status, location, contentType, body: Buffer.alloc(0) });
        }
        const encoding = String(response.headers["content-encoding"] ?? "").toLowerCase();
        const stream =
          encoding === "gzip"
            ? response.pipe(zlib.createGunzip())
            : encoding === "deflate"
              ? response.pipe(zlib.createInflate())
              : encoding === "br"
                ? response.pipe(zlib.createBrotliDecompress())
                : response;
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => resolve({ status, location, contentType, body: Buffer.concat(chunks) });
        stream.on("data", (chunk: Buffer) => {
          // Limit liczymy po rozpakowaniu: mały plik gzip może rozpakować się do gigabajtów.
          if (size >= MAX_BYTES) return;
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_BYTES) {
            finish();
            response.destroy();
          }
        });
        stream.on("end", finish);
        stream.on("error", (error) => (size > 0 ? finish() : reject(error)));
      },
    );
    request.on("error", reject);
  });
}

/** Tekst z bajtów: kodowanie z nagłówka albo z <meta charset>, domyślnie UTF-8. */
function decode(body: Buffer, contentType: string): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/)?.[1];
  const head = body.subarray(0, 2048).toString("latin1");
  const fromMeta = head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  try {
    return new TextDecoder(fromHeader ?? fromMeta ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

// ---------- HTML → tekst ----------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  oacute: "ó",
  Oacute: "Ó",
  copy: "©",
  reg: "®",
  euro: "€",
  middot: "·",
  bull: "•",
  shy: "",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const value = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : whole;
    }
    return ENTITIES[code] ?? whole;
  });
}

function attribute(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function clean(text: string): string {
  return decodeEntities(text.replace(/<[^>]*>/g, " "))
    .replace(/[ \t\f\v ]+/g, " ")
    .trim();
}

/** Zamienia HTML na tytuł, opis, czytelny tekst i listę linków. */
export function htmlToPage(html: string, base: URL): Pick<Strona, "tytul" | "opisStrony" | "tekst" | "linki"> {
  const source = html.replace(/<!--[\s\S]*?-->/g, " ");
  const tytul = clean(source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const metaTag = source.match(/<meta\b[^>]*\bname\s*=\s*["']?description["']?[^>]*>/i)?.[0];
  const opisStrony = metaTag ? attribute(metaTag, "content") : "";

  // Bez skryptów, stylów i grafik: to nie jest tekst dla człowieka.
  const body = (source.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? source).replace(
    /<(script|style|noscript|template|svg|iframe|canvas|select|button)\b[\s\S]*?<\/\1>/gi,
    " ",
  );

  const linki: Link[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (linki.length >= PAGE_MAX_LINKS) break;
    const href = attribute(` ${match[1]}`, "href");
    const tekst = clean(match[2]).slice(0, 80);
    if (!href || href.startsWith("#") || !tekst) continue;
    let target: URL;
    try {
      target = new URL(href, base);
    } catch {
      continue;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") continue;
    target.hash = "";
    if (seen.has(target.href) || target.href === base.href) continue;
    seen.add(target.href);
    linki.push({ tekst, adres: target.href.slice(0, 300) });
  }

  return { tytul, opisStrony, tekst: visibleText(body), linki };
}

// Elementy, których tekst pomijamy razem z całym wnętrzem: menu, formularze, rzeczy niewidoczne.
const SKIP_TAGS = new Set(["head", "title", "nav", "aside", "form", "dialog", "math", "object"]);
const SKIP_ROLES = new Set(["navigation", "menu", "menubar", "search", "banner", "contentinfo", "complementary", "dialog"]);
const BLOCK_TAGS = new Set(
  "p div section article main header footer h1 h2 h3 h4 h5 h6 ul ol table tr blockquote pre dl dt dd figure figcaption details summary address".split(" "),
);
const SKIP_CLASSES = /\b(dropdown|cookies?|consent)\b|(^|[\s_-])lang([\s_-]|$)/;
const VOID_TAGS = new Set("area base br col embed hr img input link meta source track wbr".split(" "));

function attributes(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of text.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    map.set(match[1].toLowerCase(), (match[2] ?? match[3] ?? match[4] ?? "").toLowerCase());
  }
  return map;
}

function skipped(name: string, attrs: Map<string, string>, outsideMain: boolean): boolean {
  if (SKIP_TAGS.has(name)) return true;
  if (outsideMain && (name === "header" || name === "footer")) return true;
  if (attrs.has("hidden") || attrs.get("aria-hidden") === "true" || SKIP_ROLES.has(attrs.get("role") ?? "")) return true;
  // Rozwijane menu, wybór języka, baner zgody na ciasteczka (po klasie albo id; samo „menu” zostaje, bo bywa kartą dań).
  return SKIP_CLASSES.test(`${attrs.get("class") ?? ""} ${attrs.get("id") ?? ""}`);
}

/**
 * Tekst, który widzi człowiek: przechodzimy po znacznikach i pomijamy całe menu, formularze i elementy ukryte.
 * Gdy strona ma <main> (albo <article>), bierzemy tylko je; inaczej całość bez nagłówka i stopki strony.
 */
function visibleText(body: string): string {
  const scopeTag = /<main\b/i.test(body) ? "main" : /<article\b/i.test(body) ? "article" : null;
  const out: string[] = [];
  let scopeDepth = 0; // ile otwartych <main>/<article>
  let skipTag: string | null = null; // pomijany element i głębokość takich samych znaczników w nim
  let skipDepth = 0;
  let last = 0;
  const inScope = () => scopeTag === null || scopeDepth > 0;
  for (const match of body.matchAll(/<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    if (!skipTag && inScope()) out.push(body.slice(last, match.index));
    last = match.index + match[0].length;
    const closing = match[1] === "/";
    const name = match[2].toLowerCase();
    const selfClosing = VOID_TAGS.has(name) || match[3].trimEnd().endsWith("/");
    if (skipTag) {
      if (name === skipTag && !selfClosing) skipDepth += closing ? -1 : 1;
      if (skipDepth === 0) skipTag = null;
      continue;
    }
    if (name === scopeTag && !selfClosing) scopeDepth = Math.max(0, scopeDepth + (closing ? -1 : 1));
    if (!closing && !selfClosing && skipped(name, attributes(match[3]), scopeTag === null)) {
      skipTag = name;
      skipDepth = 1;
      continue;
    }
    if (!inScope() && name !== scopeTag) continue;
    if (name === "li" && !closing) out.push("\n• ");
    else if (name === "br" || name === "hr" || BLOCK_TAGS.has(name)) out.push("\n");
    else if ((name === "td" || name === "th") && closing) out.push(" | ");
    else out.push(" ");
  }
  if (!skipTag && inScope()) out.push(body.slice(last));
  return decodeEntities(out.join(""))
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .trim();
}

// ---------- Narzędzie ----------

/** Wynik narzędzia z pobranego tekstu: HTML albo zwykły tekst, ucięty do PAGE_MAX_CHARS. */
export function buildPage(text: string, contentType: string, url: URL): Strona {
  const page = contentType.startsWith("text/plain") ? { tytul: "", opisStrony: "", tekst: text.trim(), linki: [] } : htmlToPage(text, url);
  const skrocono = page.tekst.length > PAGE_MAX_CHARS;
  const tekst = skrocono ? `${page.tekst.slice(0, PAGE_MAX_CHARS).trimEnd()}…` : page.tekst;
  const nazwa = page.tytul ? `„${page.tytul}”` : url.hostname;
  return {
    adres: url.href,
    tytul: page.tytul,
    opisStrony: page.opisStrony,
    tekst,
    skrocono,
    linki: page.linki,
    opis: tekst
      ? `Strona ${nazwa}: ${tekst.length} znaków tekstu${skrocono ? " (początek strony)" : ""}.`
      : `Na stronie ${nazwa} nie ma tekstu do przeczytania (może pokazuje treść dopiero przez JavaScript).`,
    zrodlo: url.href,
    pobrano: teraz(),
  };
}

/** Pobiera stronę i zwraca jej tekst albo { blad }. Nie rzuca wyjątków. */
export async function czytajStrone(adres: string): Promise<Strona | Blad> {
  const checked = checkUrl(adres);
  if (typeof checked === "string") return { blad: checked, pobrano: teraz() };
  let url = checked;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let redirects = 0; ; redirects++) {
      const response = await fetchSafe(url, signal);
      if (response.status >= 300 && response.status < 400 && response.location) {
        if (redirects >= MAX_REDIRECTS) return { blad: PAGE_ERRORS.przekierowania, pobrano: teraz() };
        const next = checkUrl(new URL(response.location, url).href);
        if (typeof next === "string") return { blad: next, pobrano: teraz() };
        url = next;
        continue;
      }
      if (response.status === 404 || response.status === 410) return { blad: "Nie ma takiej strony (błąd 404).", pobrano: teraz() };
      if (response.status === 401 || response.status === 403) {
        return { blad: `Strona nie pozwala automatom na odczyt (błąd ${response.status}).`, pobrano: teraz() };
      }
      if (response.status >= 400) return { blad: `Strona odpowiedziała błędem ${response.status}.`, pobrano: teraz() };
      if (!TEXT_TYPES.some((type) => response.contentType.startsWith(type))) {
        const type = response.contentType.split(";")[0] || "nieznany";
        return { blad: `Pod tym adresem jest plik (${type}), a nie strona z tekstem: nie umiem go przeczytać.`, pobrano: teraz() };
      }
      const page = buildPage(decode(response.body, response.contentType), response.contentType, url);
      if (page.tekst.length >= MIN_TEXT_CHARS || !response.contentType.includes("html")) return page;
      // Mało tekstu: strona pewnie buduje treść JavaScriptem. Próbujemy w przeglądarce (gdy jest).
      const rendered = await renderPage(url);
      if (!rendered) return page;
      const full = buildPage(rendered.html, "text/html", rendered.url);
      return full.tekst.length > page.tekst.length ? full : page;
    }
  } catch (error) {
    if (error instanceof PageError) return { blad: error.message, pobrano: teraz() };
    if ((error as { cause?: unknown })?.cause instanceof PageError) return { blad: PAGE_ERRORS.wewnetrzny, pobrano: teraz() };
    console.error("czytaj_strone:", url.href, error instanceof Error ? error.message : error);
    return { blad: PAGE_ERRORS.brakOdpowiedzi, pobrano: teraz() };
  }
}
