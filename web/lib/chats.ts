import type { SupabaseClient } from "@supabase/supabase-js";
import type { UIMessage } from "ai";
import { stripHeavyParts } from "./messages";

// ============================================================
// ROZMOWY W SUPABASE (tabela chats).
// Jedna rozmowa = jeden wiersz, a w polu messages cała rozmowa
// w formacie wiadomości AI SDK. Zapisujemy ją w całości po każdej odpowiedzi.
// "db" to klient zalogowanej osoby: RLS oddaje i przyjmuje tylko jej wiersze.
// ============================================================

export type ChatListItem = { id: string; title: string; updatedAt: string };
export type StoredChat = { id: string; title: string; messages: UIMessage[] };

const TITLE_LENGTH = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isChatId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Tytuł rozmowy: początek pierwszej wiadomości użytkownika. */
export function titleFrom(messages: UIMessage[]): string {
  const first = messages.find((message) => message.role === "user");
  const text = first?.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "Nowa rozmowa";
  return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1)}…` : text;
}

export async function listChats(db: SupabaseClient): Promise<ChatListItem[]> {
  const { data, error } = await db
    .from("chats")
    .select("id, title, updated_at")
    .order("updated_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at }));
}

export async function getChat(db: SupabaseClient, id: string): Promise<StoredChat | null> {
  const { data, error } = await db.from("chats").select("id, title, messages").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? { id: data.id, title: data.title, messages: data.messages as UIMessage[] } : null;
}

/**
 * Zapisuje całą rozmowę: tworzy wiersz przy pierwszej wiadomości, potem go nadpisuje.
 * Zdjęć i wygenerowanych obrazów nie zapisujemy (zamiast nich „[zdjęcie]” i obraz: null).
 */
export async function saveChat(db: SupabaseClient, id: string, messages: UIMessage[]): Promise<void> {
  const light = stripHeavyParts(messages, false);
  const { error } = await db
    .from("chats")
    .upsert({ id, title: titleFrom(light), messages: light, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}

export async function deleteChat(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("chats").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
