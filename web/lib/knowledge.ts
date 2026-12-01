import { embed, embedMany, type EmbeddingModel } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EMBEDDING_MODEL_ID } from "@/agent/config";
import type { KnowledgeStore } from "@/agent/tools";
import { embeddingModel } from "@/agent/model";
import { logUsage } from "./limits";
import { supabaseAdmin } from "./supabase-admin";

// ============================================================
// BAZA WIEDZY (lekcja 6, RAG): dokumenty, z których agent bierze odpowiedzi o firmie.
// kb_documents: jeden dokument = jeden wiersz. kb_chunks: fragmenty z embeddingami.
// Embedding to lista 1536 liczb opisująca znaczenie fragmentu. Tworzy ją ten sam model
// przy zapisie dokumentów i przy pytaniach (agent/model.ts).
//
// Czyta i wyszukuje każdy zalogowany (jego klientem, funkcja kb_match w bazie).
// Dodaje i usuwa tylko administrator: zapis kluczem secret (lib/supabase-admin.ts).
// ============================================================

export const MAX_TITLE = 200;
export const MAX_CONTENT = 20_000;
const MAX_CHUNK = 800; // dłuższy akapit dzielimy na granicy zdania
const MATCH_COUNT = 3; // tyle fragmentów dostaje agent do jednego pytania

/** Błąd z komunikatem po polsku, który można pokazać na stronie. */
export class KnowledgeError extends Error {}

export type KnowledgeDocument = { id: number; title: string; chunkCount: number; createdAt: string };

/** Akapit (tekst oddzielony pustą linią) = fragment; akapit dłuższy niż 800 znaków dzielimy na granicy zdania. */
export function splitIntoChunks(content: string): string[] {
  const paragraphs = content
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= MAX_CHUNK) {
      chunks.push(paragraph);
      continue;
    }
    let current = "";
    for (const sentence of paragraph.split(/(?<=[.!?…])\s+/)) {
      if (current && current.length + 1 + sentence.length > MAX_CHUNK) {
        chunks.push(current);
        current = "";
      }
      current = current ? `${current} ${sentence}` : sentence;
      while (current.length > MAX_CHUNK) {
        chunks.push(current.slice(0, MAX_CHUNK).trim());
        current = current.slice(MAX_CHUNK).trim();
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

export async function listDocuments(db: SupabaseClient): Promise<KnowledgeDocument[]> {
  const { data, error } = await db
    .from("kb_documents")
    .select("id, title, chunk_count, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return data.map((row) => ({ id: row.id, title: row.title, chunkCount: row.chunk_count, createdAt: row.created_at }));
}

/**
 * Import dokumentu (tylko administrator): podział na fragmenty, embeddingi, zapis.
 * Zwraca dokument i liczbę tokenów zużytych na embeddingi. Gdy coś się nie uda,
 * usuwa niedokończony dokument i zgłasza KnowledgeError z komunikatem po polsku.
 */
export async function importDocument(title: string, content: string): Promise<{ document: KnowledgeDocument; tokens: number }> {
  const pieces = splitIntoChunks(content);
  if (pieces.length === 0) throw new KnowledgeError("Treść dokumentu jest pusta.");

  let embeddings: number[][];
  let tokens = 0;
  try {
    const result = await embedMany({ model: embeddingModel(), values: pieces });
    embeddings = result.embeddings;
    tokens = result.usage?.tokens ?? 0;
  } catch (error) {
    console.error("Nie udało się utworzyć embeddingów:", error);
    throw new KnowledgeError(
      "Nie udało się utworzyć embeddingów, więc dokument nie został zapisany. Sprawdź OPENROUTER_EMBEDDING_MODEL i spróbuj ponownie.",
    );
  }

  const admin = supabaseAdmin();
  const created = await admin
    .from("kb_documents")
    .insert({ title, chunk_count: pieces.length })
    .select("id, title, chunk_count, created_at")
    .single();
  if (created.error) {
    console.error("Nie udało się zapisać dokumentu:", created.error.message);
    throw new KnowledgeError("Nie udało się zapisać dokumentu. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }

  const saved = await admin.from("kb_chunks").insert(
    pieces.map((piece, index) => ({
      document_id: created.data.id,
      chunk_index: index,
      content: piece,
      embedding: embeddings[index],
    })),
  );
  if (saved.error) {
    console.error("Nie udało się zapisać fragmentów:", saved.error.message);
    await admin.from("kb_documents").delete().eq("id", created.data.id);
    throw new KnowledgeError("Nie udało się zapisać fragmentów. Model embeddingów musi zwracać 1536 liczb.");
  }

  return {
    document: {
      id: created.data.id,
      title: created.data.title,
      chunkCount: created.data.chunk_count,
      createdAt: created.data.created_at,
    },
    tokens,
  };
}

export async function deleteDocument(id: number): Promise<void> {
  const { error } = await supabaseAdmin().from("kb_documents").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/**
 * Wyszukiwanie po znaczeniu jako zalogowana osoba: embedding pytania → kb_match → najbliższe fragmenty.
 * Embedding pytania to też wywołanie modelu: zapisujemy jego zużycie (rodzaj "embedding"), także po błędzie.
 */
export function supabaseKnowledge(db: SupabaseClient, model: EmbeddingModel = embeddingModel()): KnowledgeStore {
  return {
    async search(question) {
      let tokens = Math.ceil(question.length / 4); // szacunek, gdy model nie poda liczby
      let embedding: number[];
      try {
        const result = await embed({ model, value: question });
        embedding = result.embedding;
        tokens = result.usage?.tokens || tokens;
      } finally {
        await logUsage(db, { kind: "embedding", model: EMBEDDING_MODEL_ID, inputTokens: tokens, outputTokens: 0 }).catch(
          (error) => console.error("Nie udało się zapisać zużycia (embedding):", error),
        );
      }
      const { data, error } = await db.rpc("kb_match", { query_embedding: embedding, match_count: MATCH_COUNT });
      if (error) throw new Error(error.message);
      return ((data ?? []) as { title: string; content: string; similarity: number }[]).map((row) => ({
        tytul: row.title,
        tresc: row.content,
        podobienstwo: Math.round(row.similarity * 100) / 100,
      }));
    },
  };
}
