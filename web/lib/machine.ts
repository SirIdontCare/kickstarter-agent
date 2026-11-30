import "server-only";
import { timingSafeEqual } from "node:crypto";

// ============================================================
// DOSTĘP DLA AUTOMATÓW (cron, webhook, lekcja 9): nagłówek Authorization: Bearer <sekret>.
// Sekret jest w zmiennej środowiskowej (CRON_SECRET, WEBHOOK_SECRET), nigdy w adresie URL.
// Gdy zmiennej nie ma albo nagłówek się nie zgadza: odmowa (401), zanim cokolwiek się wykona.
// ============================================================

export function hasMachineSecret(req: Request, envName: "CRON_SECRET" | "WEBHOOK_SECRET"): boolean {
  const secret = process.env[envName];
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(req.headers.get("authorization") ?? "");
  // Porównanie w stałym czasie: po czasie odpowiedzi nie da się zgadywać sekretu znak po znaku.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
