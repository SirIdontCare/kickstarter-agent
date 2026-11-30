import { createBrowserClient } from "@supabase/ssr";

// ============================================================
// KLIENT SUPABASE W PRZEGLĄDARCE: tylko logowanie, rejestracja i wylogowanie.
// Sesję zapisuje w ciasteczkach, dzięki czemu widzi ją także serwer.
// Danych z bazy przeglądarka nie czyta sama: robi to serwer przez /api/*.
// ============================================================

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const AUTH_MISSING =
  "Logowanie nie jest skonfigurowane: brakuje NEXT_PUBLIC_SUPABASE_URL albo NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY " +
  "w pliku .env.local. Uzupełnij je i uruchom serwer ponownie.";

export function supabaseBrowser() {
  if (!url || !key) throw new Error(AUTH_MISSING);
  return createBrowserClient(url, key);
}
