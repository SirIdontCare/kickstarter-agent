/**
 * Adres w backendzie Pythona (wersja B, proxy.ts): AGENT_API_URL + ścieżka zapytania.
 * Ścieżkę dopisujemy do AGENT_API_URL, a nie liczymy względem niego: backend pod adresem
 * z podkatalogiem (np. https://serwer.pl/agent) dostaje /agent/api/chat, a nie /api/chat.
 * Serwer docelowy to zawsze ten z AGENT_API_URL, więc token nie może trafić pod inny adres.
 */
export function pythonUrl(base: string, path: string): URL {
  return new URL(`${base.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
}
