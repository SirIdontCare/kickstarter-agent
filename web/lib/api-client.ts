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
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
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

/**
 * Czytelny komunikat z odpowiedzi serwera. Obie wersje odsyłają błąd jako
 * { "error": "..." }; inne odpowiedzi (np. strona błędu) zamieniamy na ogólny tekst.
 */
export function errorText(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? "");
  try {
    const parsed = JSON.parse(text) as { error?: unknown; detail?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.detail === "string") return parsed.detail;
  } catch {
    // to nie był JSON
  }
  if (!text || text.startsWith("<") || text.length > 300) return "Coś poszło nie tak. Spróbuj ponownie.";
  return text;
}
