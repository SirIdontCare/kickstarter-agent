import "server-only";
import type { BriefingDraft } from "@/agent/briefing";
import { MODEL_ID } from "@/agent/config";
import type { Usage } from "@/agent/research";
import { supabaseAdmin } from "./supabase-admin";

// ============================================================
// BRIEFINGI W BAZIE (tabela agent_briefings, lekcja 9).
// Cron i webhook nie mają zalogowanej osoby, więc zapisujemy kluczem secret.
// Dubli pilnuje sama baza (unikalne indeksy): jeden briefing z crona dziennie
// i jedno zdarzenie na event_id, nawet gdy dwa wywołania przyjdą w tej samej chwili.
// ============================================================

export type BriefingRow = {
  id: number;
  createdAt: string;
  trigger: string;
  status: string;
  content: string;
  sources: unknown;
  eventId: string | null;
  eventType: string | null;
};

const UNIQUE_VIOLATION = "23505";

/** Czy dziś (data w Polsce) jest już briefing z crona? Sprawdzamy przed wywołaniem modelu. */
export async function hasCronBriefing(runDate: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin()
    .from("agent_briefings")
    .select("id")
    .eq("run_date", runDate)
    .eq("trigger", "cron")
    .limit(1);
  if (error) throw new Error(error.message);
  return data.length > 0;
}

export async function eventSeen(eventId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin().from("agent_briefings").select("id").eq("event_id", eventId).limit(1);
  if (error) throw new Error(error.message);
  return data.length > 0;
}

/**
 * Zużycie automatyzacji (cron, webhook) w usage_log, bez użytkownika. Wywołuje je też kod, gdy model
 * nie odpowiedział (AutomationModelError w agent/briefing.ts): zapis nie może zależeć od sukcesu.
 * Błąd zapisu trafia tylko do logów.
 */
export async function logAutomationUsage(kind: "briefing" | "webhook", usage: Usage): Promise<void> {
  if (!usage.inputTokens && !usage.outputTokens) return;
  const { error } = await supabaseAdmin().from("usage_log").insert({
    user_id: null,
    kind,
    model: MODEL_ID,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
  });
  if (error) console.error("Nie udało się zapisać zużycia automatyzacji:", error.message);
}

/** Zapis briefingu. created: false, gdy baza odrzuciła dubel (ten sam dzień z crona albo to samo event_id). */
export async function saveBriefing(
  draft: BriefingDraft,
  event?: { eventId: string; eventType: string },
): Promise<{ created: boolean; id?: number }> {
  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from("agent_briefings")
    .insert({
      run_date: draft.runDate,
      trigger: draft.trigger,
      status: draft.status,
      content: draft.content,
      sources: draft.sources,
      event_id: event?.eventId ?? null,
      event_type: event?.eventType ?? null,
    })
    .select("id")
    .single();

  // Koszt automatyzacji trafia do rejestru zużycia (bez użytkownika), także gdy baza
  // odrzuciła dubel: model już odpowiedział, więc tokeny są zużyte.
  await logAutomationUsage(draft.trigger === "webhook" ? "webhook" : "briefing", draft.usage);

  if (error?.code === UNIQUE_VIOLATION) return { created: false };
  if (error) throw new Error(error.message);
  return { created: true, id: data.id };
}

export async function listBriefings(): Promise<BriefingRow[]> {
  const { data, error } = await supabaseAdmin()
    .from("agent_briefings")
    .select("id, created_at, trigger, status, content, sources, event_id, event_type")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    trigger: row.trigger,
    status: row.status,
    content: row.content,
    sources: row.sources,
    eventId: row.event_id,
    eventType: row.event_type,
  }));
}
