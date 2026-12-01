import type { SupabaseClient } from "@supabase/supabase-js";
import { DAILY_TOKEN_LIMIT, RATE_LIMIT_PER_HOUR, TIME_ZONE } from "@/agent/config";

// ============================================================
// BEZPIECZNIKI KOSZTÓW (jak w lekcji 10).
// Przed każdym wywołaniem modelu sprawdzamy dwa limity na osobę:
//   - liczba wywołań modelu (odpowiedzi i podsumowania) w ostatniej godzinie (RATE_LIMIT_PER_HOUR),
//   - liczba tokenów od północy czasu polskiego (DAILY_TOKEN_LIMIT).
// Liczniki są w bazie (tabela usage_log), nie w pamięci serwera,
// więc działają także na Vercel, gdzie serwer startuje od nowa.
// Sama decyzja (evaluateLimits) jest czystą funkcją: da się ją przetestować bez bazy.
// ============================================================

export type UsageSnapshot = {
  messagesLastHour: number;
  tokensToday: number;
  oldestInHour: Date | null; // najstarsza odpowiedź z ostatniej godziny: od niej liczymy, kiedy limit puści
};

export type LimitVerdict = { ok: true } | { ok: false; message: string; kind: "limit_godzinowy" | "limit_dzienny" };

export type LimitConfig = { perHour: number; perDay: number };

const HOUR_MS = 60 * 60 * 1000;

export function evaluateLimits(
  usage: UsageSnapshot,
  now: Date,
  config: LimitConfig = { perHour: RATE_LIMIT_PER_HOUR, perDay: DAILY_TOKEN_LIMIT },
): LimitVerdict {
  if (usage.messagesLastHour >= config.perHour) {
    const freeAt = (usage.oldestInHour?.getTime() ?? now.getTime()) + HOUR_MS;
    const minutes = Math.max(1, Math.ceil((freeAt - now.getTime()) / 60_000));
    return {
      ok: false,
      kind: "limit_godzinowy",
      message: `Osiągnięto limit ${config.perHour} wiadomości na godzinę. Spróbuj ponownie za ${minutes} min.`,
    };
  }
  if (usage.tokensToday >= config.perDay) {
    return {
      ok: false,
      kind: "limit_dzienny",
      message: `Dzienny limit ${config.perDay} tokenów się wyczerpał. Odnowi się o północy.`,
    };
  }
  return { ok: true };
}

/** Północ w strefie TIME_ZONE (domyślnie Polska) dla dnia, w którym jest "now". */
export function startOfDay(now: Date, timeZone: string = TIME_ZONE): Date {
  const { year, month, day } = zonedParts(now, timeZone);
  const guess = Date.UTC(year, month - 1, day);
  return new Date(guess - zoneOffsetMs(new Date(guess), timeZone));
}

/**
 * Następna północ w strefie TIME_ZONE (wtedy odnawia się limit dzienny). Doba w dniu zmiany czasu
 * ma 23 albo 25 godzin, więc liczymy północ dnia, w którym jest dayStart + 36 godzin.
 */
export function nextDayStart(dayStart: Date, timeZone: string = TIME_ZONE): Date {
  return startOfDay(new Date(dayStart.getTime() + 36 * HOUR_MS), timeZone);
}

export async function readUsage(db: SupabaseClient, now: Date): Promise<UsageSnapshot> {
  const { data, error } = await db
    .rpc("usage_status", {
      hour_start: new Date(now.getTime() - HOUR_MS).toISOString(),
      day_start: startOfDay(now).toISOString(),
    })
    .single<{ messages_last_hour: number; tokens_today: number; oldest_in_hour: string | null }>();
  if (error) throw new Error(error.message);
  return {
    messagesLastHour: Number(data.messages_last_hour),
    tokensToday: Number(data.tokens_today),
    oldestInHour: data.oldest_in_hour ? new Date(data.oldest_in_hour) : null,
  };
}

export async function checkLimits(db: SupabaseClient, now: Date = new Date()): Promise<LimitVerdict> {
  return evaluateLimits(await readUsage(db, now), now);
}

export type UsageKind = "chat" | "summary" | "mission" | "triage" | "briefing" | "webhook" | "embedding" | "image";

export type UsageEntry = {
  kind: UsageKind;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

export async function logUsage(db: SupabaseClient, entry: UsageEntry): Promise<void> {
  const { error } = await db.from("usage_log").insert({
    kind: entry.kind,
    model: entry.model,
    input_tokens: Math.max(0, Math.round(entry.inputTokens)),
    output_tokens: Math.max(0, Math.round(entry.outputTokens)),
  });
  if (error) throw new Error(error.message);
}

// ---------- pomocnicze: strefy czasowe bez dodatkowych bibliotek ----------

function zonedParts(date: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** O ile czas w strefie wyprzedza UTC w danej chwili (w Polsce 1 h zimą, 2 h latem). */
function zoneOffsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
