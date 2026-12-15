import { embed, type EmbeddingModel } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EMBEDDING_MODEL_ID } from "@/agent/config";
import { embeddingModel } from "@/agent/model";
import type { KnowledgeStore } from "@/agent/tools";
import { logUsage } from "./limits";

// ============================================================
// WYSZUKIWANIE W BAZIE WIEDZY (lekcja 6, RAG). Zużycie zapisuje zawsze klient zalogowanej osoby.
// Szuka ten sam klient (RLS: tylko dokumenty publiczne) albo, dla administratora w czacie,
// klient z lib/knowledge.ts: knowledgeReader (także dokumenty wewnętrzne). Osobny plik, bo ten kod
// działa w każdej odpowiedzi agenta i w triage, a test może go uruchomić bez serwera.
// ============================================================

const MATCH_COUNT = 3; // tyle fragmentów dostaje agent do jednego pytania

/**
 * Wyszukiwanie po znaczeniu: embedding pytania → kb_match → najbliższe fragmenty.
 * Embedding pytania to też wywołanie modelu: zapisujemy jego zużycie (rodzaj "embedding") klientem osoby (db),
 * także po błędzie. searchDb: kto szuka (domyślnie ta sama osoba, czyli tylko dokumenty publiczne).
 */
export function supabaseKnowledge(
  db: SupabaseClient,
  model: EmbeddingModel = embeddingModel(),
  searchDb: SupabaseClient = db,
): KnowledgeStore {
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
      const { data, error } = await searchDb.rpc("kb_match", { query_embedding: embedding, match_count: MATCH_COUNT });
      if (error) throw new Error(error.message);
      return ((data ?? []) as { title: string; content: string; similarity: number }[]).map((row) => ({
        tytul: row.title,
        tresc: row.content,
        podobienstwo: Math.round(row.similarity * 100) / 100,
      }));
    },
  };
}
