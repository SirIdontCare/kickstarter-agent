import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MODEL_ID } from "@/agent/config";
import { chatModel } from "@/agent/model";
import { czytajStrone } from "@/agent/pages";
import { quarantinedReader, type PageReader } from "@/agent/quarantine";
import { logUsage } from "./limits";

// ============================================================
// CZYTANIE STRON ZALOGOWANEJ OSOBY: pobranie (agent/pages.ts) i wyciąg w kwarantannie
// (agent/quarantine.ts) modelem rozmowy. Wyciąg to osobne wywołanie modelu w ramach odpowiedzi
// w czacie, więc zapisujemy je w usage_log jako "chat" (liczy się do limitów, widać je na dashboardzie),
// także gdy się nie uda.
// ============================================================

export function quarantinedPages(db: SupabaseClient): PageReader {
  return quarantinedReader({
    fetchPage: czytajStrone,
    model: chatModel(),
    onUsage: (usage) => logUsage(db, { kind: "chat", model: MODEL_ID, ...usage }),
  });
}
