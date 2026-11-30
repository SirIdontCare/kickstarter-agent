import type { UIMessage } from "ai";
import { MAX_CHAT_CHARS, MAX_CHAT_MESSAGES, MAX_IMAGE_CHARS, MAX_MESSAGE_CHARS } from "@/agent/config";
import { INPUT_REJECTED_MESSAGE, findInjection } from "@/agent/security";
import { isChatId } from "./chats";
import { stripHeavyParts } from "./messages";

// ============================================================
// WSPÓLNE ODPOWIEDZI I SPRAWDZANIE ZAPYTAŃ endpointów /api/*.
// Format błędu jest taki sam w wersji web i Python: { "error": "komunikat po polsku" }.
// ============================================================

export function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

export function unauthorized(): Response {
  return jsonError(401, "Brak dostępu. Zaloguj się.");
}

export function forbidden(): Response {
  return jsonError(403, "Brak dostępu.");
}

export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_IMAGES = 3;

export type ChatRequest = { id: string; messages: UIMessage[] };

export type ChatRequestResult =
  | { ok: true; value: ChatRequest }
  | { ok: false; error: string; rejectedInput?: string };

/**
 * Sprawdza zapytanie z czatu (wysyła je useChat): numer rozmowy, rozmiar, ostatnia wiadomość.
 * Ostatnia wiadomość może być też od agenta: tak wraca rozmowa po kliknięciu
 * "Zatwierdź" albo "Odrzuć" przy narzędziu.
 * rejectedInput = zwrot z listy prób manipulacji (do dziennika bezpieczeństwa).
 */
export function parseChatRequest(body: unknown): ChatRequestResult {
  const data = (body ?? {}) as { id?: unknown; messages?: unknown };
  if (!isChatId(data.id)) return { ok: false, error: "Nieprawidłowy numer rozmowy." };
  if (!Array.isArray(data.messages) || data.messages.length === 0) return { ok: false, error: "Brak wiadomości." };
  if (data.messages.length > MAX_CHAT_MESSAGES) {
    return { ok: false, error: "Ta rozmowa jest już bardzo długa. Zacznij nową rozmowę." };
  }
  const wellFormed = (data.messages as unknown[]).every((message) => {
    const parts = (message as { parts?: unknown } | null)?.parts;
    return Array.isArray(parts) && parts.every((part) => part !== null && typeof part === "object");
  });
  if (!wellFormed) return { ok: false, error: "Nieprawidłowy format wiadomości." };

  // Zdjęcia zostają tylko w ostatniej wiadomości; reszta rozmowy bez ciężkich danych.
  const messages = stripHeavyParts(data.messages as UIMessage[], true);
  // Całą rozmowę przysyła przeglądarka: pilnujemy jej łącznego rozmiaru, nie tylko ostatniej wiadomości.
  if (JSON.stringify(stripHeavyParts(messages, false)).length > MAX_CHAT_CHARS) {
    return { ok: false, error: "Ta rozmowa jest już bardzo długa. Zacznij nową rozmowę." };
  }

  const last = messages[messages.length - 1];
  if (last.role === "user") {
    const files = last.parts.filter((part) => part.type === "file");
    if (files.length > MAX_IMAGES) return { ok: false, error: `Najwyżej ${MAX_IMAGES} zdjęcia w jednej wiadomości.` };
    for (const file of files) {
      if (file.type !== "file") continue;
      // Adres data: musi mieć ten sam typ co część "file": model dostaje typ z adresu,
      // więc "image/png" z adresem data:application/pdf przemyciłby inny plik.
      const url: unknown = file.url;
      if (
        !ALLOWED_IMAGE_TYPES.includes(file.mediaType) ||
        typeof url !== "string" ||
        !(url.startsWith(`data:${file.mediaType};`) || url.startsWith(`data:${file.mediaType},`))
      ) {
        return { ok: false, error: "Można dodać tylko zdjęcie jpg, png albo webp." };
      }
      if (file.url.length > MAX_IMAGE_CHARS) return { ok: false, error: "Zdjęcie jest za duże (najwyżej ok. 3 MB)." };
    }

    const text = textOf(last);
    if (!text && files.length === 0) return { ok: false, error: "Wiadomość jest pusta." };
    if (text.length > MAX_MESSAGE_CHARS) {
      return { ok: false, error: `Wiadomość jest za długa (limit ${MAX_MESSAGE_CHARS} znaków).` };
    }
  }
  // Historię przysyła przeglądarka, więc sprawdzamy wszystkie wiadomości użytkownika, nie tylko ostatnią.
  for (const message of messages) {
    if (message.role !== "user") continue;
    const injection = findInjection(textOf(message));
    if (injection) return { ok: false, error: INPUT_REJECTED_MESSAGE, rejectedInput: `zwrot: ${injection}` };
  }
  return { ok: true, value: { id: data.id, messages } };
}

function textOf(message: UIMessage): string {
  return message.parts.map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : "")).join("").trim();
}
