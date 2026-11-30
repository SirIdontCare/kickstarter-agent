import type { SupabaseClient } from "@supabase/supabase-js";
import type { Note, NotesStore } from "@/agent/tools";

// ============================================================
// NOTATKI W SUPABASE: magazyn, z którego korzystają narzędzia agenta.
// "db" to klient zalogowanej osoby, więc RLS pilnuje, że każdy widzi
// i zapisuje tylko swoje notatki. Kolumnę user_id wypełnia sama baza.
// ============================================================

type NoteRow = { id: number; content: string; created_at: string };

const toNote = (row: NoteRow): Note => ({ id: row.id, content: row.content, createdAt: row.created_at });

export function supabaseNotes(db: SupabaseClient): NotesStore {
  return {
    async list(limit) {
      const { data, error } = await db
        .from("notes")
        .select("id, content, created_at")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new Error(`Nie udało się wczytać notatek: ${error.message}`);
      return (data as NoteRow[]).map(toNote);
    },
    async add(content) {
      const { data, error } = await db.from("notes").insert({ content }).select("id, content, created_at").single();
      if (error) throw new Error(`Nie udało się zapisać notatki: ${error.message}`);
      return toNote(data as NoteRow);
    },
  };
}
