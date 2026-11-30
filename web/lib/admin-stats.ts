import "server-only";
import { DAILY_ALERT_RATIO, DAILY_TOKEN_LIMIT, RATE_LIMIT_PER_HOUR, TIME_ZONE } from "@/agent/config";
import { estimateCostUsd } from "@/agent/prices";
import { dzisiaj } from "@/agent/sources";
import { startOfDay } from "./limits";
import { supabaseAdmin } from "./supabase-admin";

// ============================================================
// ZESTAWIENIA DLA ADMINISTRATORA (lekcje 10-11). Liczy je baza (funkcje admin_*
// w supabase/schema.sql), a wywołuje serwer kluczem secret po sprawdzeniu ADMIN_EMAILS.
// ============================================================

type UsageByUser = {
  user_id: string | null;
  email: string | null;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  limit_hits: number;
};

export async function securityOverview(now: Date = new Date()) {
  const admin = supabaseAdmin();
  const dayStart = startOfDay(now);
  const resetAt = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  const [events, usage] = await Promise.all([
    admin.rpc("admin_security_events", { limit_count: 50 }),
    admin.rpc("admin_usage_by_user", { day_start: dayStart.toISOString() }),
  ]);
  if (events.error) throw new Error(events.error.message);
  if (usage.error) throw new Error(usage.error.message);

  const users = (usage.data as UsageByUser[]).filter((row) => row.user_id);
  const alerts: { email: string; powod: string }[] = [];
  for (const row of users) {
    const tokens = Number(row.input_tokens) + Number(row.output_tokens);
    const email = row.email ?? "(nieznany)";
    if (Number(row.limit_hits) > 0) alerts.push({ email, powod: `Dziś przekroczył limit (${row.limit_hits}×).` });
    else if (tokens >= DAILY_TOKEN_LIMIT * DAILY_ALERT_RATIO) {
      alerts.push({ email, powod: `Zużył ${Math.round((tokens / DAILY_TOKEN_LIMIT) * 100)}% dziennego limitu tokenów.` });
    }
  }

  return {
    dayStart: dayStart.toISOString(),
    resetAt: resetAt.toISOString(),
    dailyTokenLimit: DAILY_TOKEN_LIMIT,
    ratePerHour: RATE_LIMIT_PER_HOUR,
    events: (events.data as { id: number; created_at: string; email: string | null; kind: string; reason: string }[]).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      email: row.email ?? "(nieznany)",
      kind: row.kind,
      reason: row.reason,
    })),
    alerts,
    topUsers: users.slice(0, 10).map((row) => ({
      email: row.email ?? "(nieznany)",
      calls: Number(row.calls),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      limitHits: Number(row.limit_hits),
    })),
  };
}

type DailyRow = {
  day: string;
  model: string | null;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  active_users: number;
  new_chats: number;
};

export async function dashboard(days: 7 | 30, now: Date = new Date()) {
  const admin = supabaseAdmin();
  const today = dzisiaj(TIME_ZONE, now);
  const sinceDate = new Date(`${today}T12:00:00Z`);
  sinceDate.setUTCDate(sinceDate.getUTCDate() - (days - 1));
  const since = sinceDate.toISOString().slice(0, 10);

  const [daily, usage] = await Promise.all([
    admin.rpc("admin_daily_stats", { since }),
    admin.rpc("admin_usage_by_user", { day_start: startOfDay(sinceDate).toISOString() }),
  ]);
  if (daily.error) throw new Error(daily.error.message);
  if (usage.error) throw new Error(usage.error.message);

  // Wiersze dzień + model → jeden wiersz na dzień, z kosztem z cennika (agent/prices.ts).
  const byDay = new Map<string, { day: string; users: number; chats: number; inputTokens: number; outputTokens: number; costUsd: number | null }>();
  let unknownCostCalls = 0;
  let pricedCalls = 0;
  for (const row of daily.data as DailyRow[]) {
    const day = String(row.day).slice(0, 10);
    const entry = byDay.get(day) ?? { day, users: Number(row.active_users), chats: Number(row.new_chats), inputTokens: 0, outputTokens: 0, costUsd: null };
    if (row.model) {
      entry.inputTokens += Number(row.input_tokens);
      entry.outputTokens += Number(row.output_tokens);
      const cost = estimateCostUsd(row.model, Number(row.input_tokens), Number(row.output_tokens));
      if (cost === null) unknownCostCalls += Number(row.calls);
      else {
        pricedCalls += Number(row.calls);
        entry.costUsd = (entry.costUsd ?? 0) + cost;
      }
    }
    byDay.set(day, entry);
  }
  const series = [...byDay.values()].map((entry) => ({ ...entry, costUsd: entry.costUsd ?? 0 }));
  const sum = (key: "chats" | "inputTokens" | "outputTokens") => series.reduce((total, entry) => total + entry[key], 0);
  const users = (usage.data as UsageByUser[]).filter((row) => row.user_id && Number(row.calls) > 0).length;

  return {
    days,
    since,
    tiles: {
      users,
      chats: sum("chats"),
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      costUsd: pricedCalls > 0 ? series.reduce((total, entry) => total + entry.costUsd, 0) : null,
      unknownCostCalls,
    },
    series,
  };
}
