import "server-only"; // ten plik wolno importować tylko po stronie serwera
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// ============================================================
// KLIENT Z KLUCZEM SECRET — omija RLS, więc używamy go tylko tam, gdzie nie ma
// zalogowanej osoby albo potrzebne są dane wielu osób:
//   - cron i webhook (lib/briefings.ts): zapis briefingów,
//   - baza wiedzy: dodawanie i usuwanie dokumentów (tylko administrator),
//   - panele /admin: zestawienia (tylko administrator).
// Dane zalogowanej osoby (rozmowy, notatki, profil) czytamy jej klientem z lib/supabase-server.ts.
// Klucz secret nigdy nie trafia do przeglądarki: żadnego NEXT_PUBLIC_ i żadnego importu w "use client".
// ============================================================

export const ADMIN_DB_MISSING =
  "Brakuje SUPABASE_SECRET_KEY w konfiguracji serwera (Supabase → Settings → API Keys, klucz sb_secret_).";

export function isAdminDbConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);
}

export function supabaseAdmin(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error(ADMIN_DB_MISSING);
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
