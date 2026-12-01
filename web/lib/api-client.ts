import type { UIMessage } from "ai";

// ============================================================
// ZAPYTANIA PRZEGLĄDARKI DO /api/*.
// Interfejs rozmawia z serwerem wyłącznie przez te funkcje i przez useChat.
// Dlatego działa tak samo z agentem w TypeScript i z backendem w Pythonie.
// ============================================================

export type ChatListItem = { id: string; title: string; updatedAt: string };
export type Summary = { temat: string; najwazniejsze: string[]; nastepne_kroki: string[] };

/** Zapytanie do /api/* z obsługą błędów: 401 → logowanie, inne → czytelny komunikat. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  } catch (error) {
    throw new Error(errorText(error)); // brak połączenia
  }
  if (response.status === 401) {
    window.location.assign("/login");
    throw new Error("Sesja wygasła. Zaloguj się ponownie.");
  }
  if (!response.ok) throw new Error(errorText(await response.text()));
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export async function fetchChats(): Promise<ChatListItem[]> {
  return (await api<{ chats: ChatListItem[] }>("/api/chats")).chats;
}

export async function fetchChat(id: string): Promise<{ id: string; title: string; messages: UIMessage[] }> {
  return api(`/api/chats/${id}`);
}

export async function removeChat(id: string): Promise<void> {
  await api(`/api/chats/${id}`, { method: "DELETE" });
}

export async function fetchSummary(chatId: string): Promise<Summary> {
  return api("/api/summary", { method: "POST", body: JSON.stringify({ chatId }) });
}

export const GENERIC_ERROR = "Coś poszło nie tak. Spróbuj ponownie.";
export const NETWORK_ERROR = "Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.";
export const TOO_LARGE_ERROR = "Wiadomość jest za duża, żeby ją wysłać. Wyślij mniej zdjęć albo mniejsze.";

/** Strona błędu Vercel po angielsku ma kod w stylu FUNCTION_INVOCATION_FAILED. */
const VERCEL_ERROR_CODE = /\b[A-Z]{3,}(?:_[A-Z]+)+\b/;
/** Opisy błędów HTTP po angielsku (np. z serwera pośredniczącego). */
const HTTP_ERROR_PHRASE = /^(internal server error|bad gateway|gateway time-?out|service unavailable|not found|forbidden|an error occurred)/i;

/**
 * Czytelny komunikat po polsku. Obie wersje serwera odsyłają błąd jako { "error": "..." }, a błąd
 * w trakcie odpowiedzi agenta jako gotowy tekst po polsku. Błędy sieci z przeglądarki i strony
 * błędów po angielsku (np. Vercel) zamieniamy na nasz tekst.
 */
export function errorText(raw: unknown): string {
  const text = (raw instanceof Error ? raw.message : String(raw ?? "")).trim();
  try {
    const parsed = JSON.parse(text) as { error?: unknown; detail?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.detail === "string") return parsed.detail;
  } catch {
    // to nie był JSON
  }
  // Vercel odrzuca zapytania większe niż 4,5 MB (413, FUNCTION_PAYLOAD_TOO_LARGE).
  if (/payload_too_large|entity too large|payload too large/i.test(text)) return TOO_LARGE_ERROR;
  // fetch bez połączenia: Chrome „Failed to fetch”, Firefox „NetworkError…”, Safari „Load failed”.
  if (raw instanceof TypeError || /failed to fetch|networkerror|load failed|network request failed/i.test(text)) {
    return NETWORK_ERROR;
  }
  if (!text || text.startsWith("<") || text.length > 300 || VERCEL_ERROR_CODE.test(text) || HTTP_ERROR_PHRASE.test(text)) {
    return GENERIC_ERROR;
  }
  return text;
}
