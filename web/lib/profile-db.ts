import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanProfile, mergeProfile, type Profile, type ProfileStore } from "@/agent/tools";

// ============================================================
// PROFIL W SUPABASE (lekcja 5): to, co agent pamięta o zalogowanej osobie.
// Jeden wiersz na osobę (tabela profiles). "db" to klient tej osoby, więc RLS
// pilnuje, że nikt nie odczyta ani nie zmieni cudzego profilu.
// ============================================================

const EMPTY: Profile = { name: null, preferences: {} };

export function supabaseProfile(db: SupabaseClient): ProfileStore {
  async function load(): Promise<Profile> {
    const { data, error } = await db.from("profiles").select("name, preferences").maybeSingle();
    if (error) throw new Error(`Nie udało się wczytać profilu: ${error.message}`);
    if (!data) return EMPTY;
    // Profil da się zmienić także z pominięciem aplikacji (to dane tej osoby), więc przycinamy go przy odczycie.
    return cleanProfile(data.name, data.preferences);
  }

  return {
    load,
    async remember(name, preferences) {
      const profile: Profile = mergeProfile(await load(), name, preferences);
      // upsert: wiersz tej osoby już jest — aktualizuj; nie ma — dodaj. user_id wypełnia baza (auth.uid()).
      const { error } = await db
        .from("profiles")
        .upsert({ name: profile.name, preferences: profile.preferences, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error) throw new Error(`Nie udało się zapisać profilu: ${error.message}`);
      return profile;
    },
    async forget() {
      const { error } = await db.from("profiles").delete().not("user_id", "is", null);
      if (error) throw new Error(`Nie udało się usunąć profilu: ${error.message}`);
    },
  };
}
