import "server-only"; // ten plik wolno importować tylko po stronie serwera
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

// ============================================================
// KTO JEST ZALOGOWANY i jego klient bazy (serwer).
// Klient powstaje przy każdym zapytaniu: klucz publishable + sesja z ciasteczek.
// Baza widzi wtedy konkretną osobę, a reguły RLS oddają tylko jej wiersze.
// Kluczem secret ta aplikacja się nie posługuje.
// ============================================================

export type Auth = {
  userId: string;
  email: string;
  db: SupabaseClient; // klient tej osoby: rozmowy, notatki, rejestr użycia
};

export function isAuthConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
}

/**
 * Zalogowana osoba i jej klient bazy albo null.
 * getClaims() SPRAWDZA podpis sesji, nie ufa samemu ciasteczku. Nie używaj tu getSession().
 * Identyfikator użytkownika bierzemy wyłącznie stąd: nigdy z formularza, adresu ani od modelu.
 */
export async function getAuth(): Promise<Auth | null> {
  // Ciasteczka czytamy na samym początku: dzięki temu strona powstaje przy każdym wejściu,
  // a nie raz podczas budowania aplikacji (nawet gdy brakuje konfiguracji).
  const cookieStore = await cookies();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;

  const db = createServerClient(url, key, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Strona (Server Component) nie może zapisywać ciasteczek. To nie błąd:
          // sesję odświeża proxy.ts przy każdym wejściu.
        }
      },
    },
  });

  const { data, error } = await db.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) return null;
  return { userId: claims.sub, email: typeof claims.email === "string" ? claims.email : "", db };
}
