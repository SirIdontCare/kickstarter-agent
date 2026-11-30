import "server-only";
import { isAdminEmail } from "./admin";
import { forbidden, jsonError, unauthorized } from "./http";
import { checkLimits } from "./limits";
import { logSecurityEvent } from "./security-log";
import { getAuth, type Auth } from "./supabase-server";

// ============================================================
// BRAMKI ENDPOINTÓW: kto pyta i czy może jeszcze wywołać model.
// Każdy endpoint zaczyna się od jednej z nich, zanim dotknie bazy albo modelu.
// ============================================================

type Gate = { auth: Auth; response?: never } | { auth?: never; response: Response };

/** Zalogowana osoba albo odpowiedź 401. */
export async function requireUser(): Promise<Gate> {
  const auth = await getAuth();
  return auth ? { auth } : { response: unauthorized() };
}

/** Administrator (e-mail w ADMIN_EMAILS) albo 401/403. */
export async function requireAdmin(): Promise<Gate> {
  const auth = await getAuth();
  if (!auth) return { response: unauthorized() };
  if (!isAdminEmail(auth.email)) return { response: forbidden() };
  return { auth };
}

/**
 * Limity kosztów przed wywołaniem modelu (lekcja 10). Zwraca odpowiedź 429/503, gdy nie wolno,
 * albo null, gdy można. Przekroczenie limitu trafia do dziennika bezpieczeństwa.
 */
export async function limitBlock(auth: Auth): Promise<Response | null> {
  try {
    const verdict = await checkLimits(auth.db);
    if (verdict.ok) return null;
    await logSecurityEvent(auth.db, verdict.kind, verdict.message);
    return jsonError(429, verdict.message);
  } catch (error) {
    console.error("Nie udało się sprawdzić limitów:", error);
    return jsonError(503, "Nie udało się sprawdzić limitów użycia. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}
