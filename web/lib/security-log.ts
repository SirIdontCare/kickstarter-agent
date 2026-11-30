import type { SupabaseClient } from "@supabase/supabase-js";

// ============================================================
// DZIENNIK BEZPIECZEŃSTWA (lekcja 10): każda blokada trafia do tabeli security_log.
// Zapisujemy rodzaj i krótki powód, nigdy pełnej treści rozmowy.
// Zapis klientem zalogowanej osoby (user_id wypełnia baza); całość czyta tylko administrator.
// ============================================================

export type SecurityKind = "odrzucone_wejscie" | "zatrzymana_odpowiedz" | "limit_godzinowy" | "limit_dzienny";

export async function logSecurityEvent(db: SupabaseClient, kind: SecurityKind, reason: string): Promise<void> {
  const { error } = await db.from("security_log").insert({ kind, reason: reason.slice(0, 300) });
  if (error) console.error("Nie udało się zapisać zdarzenia bezpieczeństwa:", error.message);
}
