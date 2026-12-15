import type { Browser } from "playwright-core";
import { checkUrl, fetchSafe } from "./pages";

// ============================================================
// PRZEGLĄDARKA DLA STRON Z JAVASCRIPTEM (Playwright) w narzędziu czytaj_strone.
// Wersja Python: python/app/agent/browser.py.
//
// Część stron (np. duże portale) przysyła prawie pusty HTML, a treść dokłada JavaScriptem.
// Gdy zwykłe pobranie daje za mało tekstu (agent/pages.ts: MIN_TEXT_CHARS), otwieramy stronę
// w Chromium bez okna i bierzemy HTML po wykonaniu skryptów.
//
// Bezpieczeństwo (nie usuwaj): przeglądarka sama nie łączy się z siecią. Każde zapytanie strony
// (dokument, skrypty, dane) przechwytujemy i pobieramy przez fetchSafe: tylko GET, tylko internet,
// adres sprawdzony tak samo jak przy zwykłym czytaniu. WebSockety i service workery są wyłączone,
// obrazy, filmy i czcionki pomijamy. Najwyżej 15 s i 60 zapytań na stronę.
//
// Skąd przeglądarka: Chromium z Playwright (raz: npx playwright install chromium), a gdy go nie ma,
// Chrome albo Edge z komputera. Na Vercel przeglądarki nie ma: czytaj_strone działa wtedy bez niej.
// PAGE_BROWSER=0 w .env.local wyłącza przeglądarkę.
// ============================================================

const RENDER_TIMEOUT_MS = 15_000;
const MAX_REQUESTS = 60;
const SKIPPED_TYPES = new Set(["image", "media", "font"]);
let unavailable = false; // po nieudanym starcie nie próbujemy ponownie w tym samym procesie

async function launch(): Promise<Browser | null> {
  if (unavailable || process.env.PAGE_BROWSER === "0") return null;
  try {
    const { chromium } = await import("playwright-core");
    for (const channel of [undefined, "chrome", "msedge"]) {
      try {
        return await chromium.launch({ headless: true, channel });
      } catch {
        // ta przeglądarka nie jest zainstalowana: następna
      }
    }
  } catch {
    // brak biblioteki playwright-core
  }
  unavailable = true;
  console.warn("czytaj_strone: brak przeglądarki dla stron z JavaScriptem (npx playwright install chromium).");
  return null;
}

/** HTML strony po wykonaniu JavaScriptu albo null (brak przeglądarki, błąd, za długo). */
export async function renderPage(url: URL): Promise<{ html: string; url: URL } | null> {
  const browser = await launch();
  if (!browser) return null;
  const signal = AbortSignal.timeout(RENDER_TIMEOUT_MS);
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
      userAgent: "agent-z-kursu/2.0 (projekt edukacyjny)",
    });
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    let requests = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      requests += 1;
      const target = checkUrl(request.url());
      if (requests > MAX_REQUESTS || request.method() !== "GET" || SKIPPED_TYPES.has(request.resourceType()) || typeof target === "string") {
        return route.abort("blockedbyclient");
      }
      try {
        const response = await fetchSafe(target, signal, true);
        const headers: Record<string, string> = {};
        if (response.contentType) headers["content-type"] = response.contentType;
        if (response.location) headers.location = response.location; // przekierowanie: przeglądarka wróci tu z nowym adresem
        await route.fulfill({ status: response.status, headers, body: response.body });
      } catch {
        await route.abort("failed").catch(() => {});
      }
    });
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: RENDER_TIMEOUT_MS });
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {}); // dane dociągane skryptami
    const finalUrl = checkUrl(page.url());
    return { html: await page.content(), url: typeof finalUrl === "string" ? url : finalUrl };
  } catch (error) {
    console.error("czytaj_strone: przeglądarka nie otworzyła strony:", url.href, error instanceof Error ? error.message : error);
    return null;
  } finally {
    await browser.close().catch(() => {});
  }
}
