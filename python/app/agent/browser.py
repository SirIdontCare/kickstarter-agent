"""PRZEGLĄDARKA DLA STRON Z JAVASCRIPTEM (Playwright) w narzędziu czytaj_strone.
Odpowiednik web/agent/browser.ts.

Część stron (np. duże portale) przysyła prawie pusty HTML, a treść dokłada JavaScriptem.
Gdy zwykłe pobranie daje za mało tekstu (pages.py: MIN_TEXT_CHARS), otwieramy stronę
w Chromium bez okna i bierzemy HTML po wykonaniu skryptów.

Bezpieczeństwo (nie usuwaj): przeglądarka sama nie łączy się z siecią. Każde zapytanie strony
(dokument, skrypty, dane) przechwytujemy i pobieramy przez fetch_safe: tylko GET, tylko internet,
adres sprawdzony tak samo jak przy zwykłym czytaniu. WebSockety i service workery są wyłączone,
obrazy, filmy i czcionki pomijamy. Najwyżej 15 s i 60 zapytań na stronę.

Playwright to dodatek: uv sync --extra przegladarka, a potem raz: uv run playwright install chromium.
Bez Chromium z Playwright próbujemy Chrome albo Edge z komputera. Bez dodatku czytaj_strone działa
bez przeglądarki. PAGE_BROWSER=0 w .env wyłącza przeglądarkę.
"""

import asyncio
import logging
import os
import re
from typing import Any

import httpx

from .pages import check_url, fetch_safe, internet_only_pool

log = logging.getLogger("agent")

RENDER_TIMEOUT_S = 15.0
MAX_REQUESTS = 60
SKIPPED_TYPES = {"image", "media", "font"}
USER_AGENT = "agent-z-kursu/2.0 (projekt edukacyjny)"
_unavailable = False  # po nieudanym starcie nie próbujemy ponownie w tym samym procesie


def _give_up(reason: str) -> None:
    global _unavailable
    _unavailable = True
    log.warning("czytaj_strone: brak przeglądarki dla stron z JavaScriptem (%s).", reason)


async def render_page(url: httpx.URL) -> tuple[str, httpx.URL] | None:
    """HTML strony po wykonaniu JavaScriptu i jej końcowy adres albo None (brak przeglądarki, błąd, za długo)."""
    if _unavailable or os.getenv("PAGE_BROWSER") == "0":
        return None
    try:
        from playwright.async_api import Route, WebSocketRoute, async_playwright
    except ImportError:
        _give_up("uv sync --extra przegladarka")
        return None
    try:
        async with asyncio.timeout(RENDER_TIMEOUT_S + 5), async_playwright() as playwright:
            browser = None
            for channel in (None, "chrome", "msedge"):
                try:
                    browser = await playwright.chromium.launch(headless=True, channel=channel)
                    break
                except Exception:  # noqa: BLE001 (ta przeglądarka nie jest zainstalowana: następna)
                    continue
            if browser is None:
                _give_up("uv run playwright install chromium")
                return None
            try:
                context = await browser.new_context(service_workers="block", accept_downloads=False, user_agent=USER_AGENT)

                async def close_socket(socket: WebSocketRoute) -> None:
                    await socket.close()

                await context.route_web_socket(re.compile(".*"), close_socket)
                requests = 0
                async with internet_only_pool() as pool:

                    async def handle(route: Route) -> None:
                        nonlocal requests
                        request = route.request
                        requests += 1
                        target = check_url(request.url)
                        if (
                            requests > MAX_REQUESTS
                            or request.method != "GET"
                            or request.resource_type in SKIPPED_TYPES
                            or isinstance(target, str)
                        ):
                            await route.abort("blockedbyclient")
                            return
                        try:
                            status, location, content_type, body = await fetch_safe(pool, target, any_type=True)
                        except Exception:  # noqa: BLE001 (adres wewnętrzny albo strona nie odpowiada)
                            await route.abort("failed")
                            return
                        headers: dict[str, Any] = {}
                        if content_type:
                            headers["content-type"] = content_type
                        if location:  # przekierowanie: przeglądarka wróci tu z nowym adresem
                            headers["location"] = location
                        await route.fulfill(status=status, headers=headers, body=body)

                    await context.route("**/*", handle)
                    page = await context.new_page()
                    await page.goto(str(url), wait_until="domcontentloaded", timeout=RENDER_TIMEOUT_S * 1000)
                    try:
                        await page.wait_for_load_state("networkidle", timeout=4000)  # dane dociągane skryptami
                    except Exception:  # noqa: BLE001
                        pass
                    html = await page.content()
                    final = check_url(page.url)
                    return html, url if isinstance(final, str) else final
            finally:
                await browser.close()
    except Exception as error:  # noqa: BLE001 (przeglądarka to dodatek: bez niej zostaje zwykły tekst)
        log.warning("czytaj_strone: przeglądarka nie otworzyła strony %s: %s", url, error)
        return None
