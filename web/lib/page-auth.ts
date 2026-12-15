import "server-only";
import { redirect } from "next/navigation";
import { isAdminEmail } from "./admin";
import { isBillingConfigured } from "./billing";
import { pythonUrl } from "./python-url";
import { getAuth } from "./supabase-server";

// Strony aplikacji: serwer sprawdza logowanie przed pokazaniem czegokolwiek.
// proxy.ts to tylko pierwsza bramka; dane i tak przychodzą przez /api/*, które sprawdzają same.

export async function pageUser(): Promise<{ email: string; isAdmin: boolean; billing: boolean }> {
  const auth = await getAuth();
  if (!auth) redirect("/login");
  return { email: auth.email, isAdmin: isAdminEmail(auth.email), billing: await billingInMenu() };
}

// ---------- Czy pokazać w menu zakładkę „Plan” (moduł płatności) ----------
// Wersja A: klucze Stripe są w web/.env.local. Wersja B: w python/.env, więc pytamy backend
// (/api/health, pole billing) i pamiętamy odpowiedź przez minutę. To tylko wygląd menu:
// o dostępie decydują endpointy.

let cached: { value: boolean; at: number } | null = null;

async function billingInMenu(): Promise<boolean> {
  const python = process.env.AGENT_API_URL?.trim();
  if (!python) return isBillingConfigured();
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  let value = false;
  try {
    const response = await fetch(pythonUrl(python, "/api/health"), { signal: AbortSignal.timeout(2000), cache: "no-store" });
    value = response.ok && (await response.json())?.billing === true;
  } catch {
    value = false; // backend nie odpowiada: menu bez zakładki, reszta strony działa
  }
  cached = { value, at: Date.now() };
  return value;
}
