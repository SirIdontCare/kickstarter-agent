import { mergeProfile, type KnowledgeStore, type Note, type NotesStore, type Profile, type ProfileStore } from "@/agent/tools";

// ============================================================
// MAGAZYNY W PAMIĘCI: notatki, profil i baza wiedzy bez bazy danych.
// Do testów (npm test) i ewaluacji (npm run evals): bez Supabase i bez logowania.
// Wersje z bazą: lib/notes-db.ts, lib/profile-db.ts, lib/knowledge.ts.
// ============================================================

/** Magazyn w pamięci: do testów i ewaluacji, bez bazy. */
export function memoryNotes(initial: string[] = []): NotesStore & { all: Note[] } {
  const all: Note[] = [];
  let nextId = 1;
  const add = async (content: string) => {
    const note = { id: nextId++, content, createdAt: new Date().toISOString() };
    all.unshift(note);
    return note;
  };
  for (const content of initial) void add(content);
  return {
    all,
    add,
    async list(limit) {
      return all.slice(0, limit);
    },
  };
}

/** Profil w pamięci: do testów i ewaluacji. */
export function memoryProfile(initial: Profile = { name: null, preferences: {} }): ProfileStore & { current: Profile } {
  const state = { current: { ...initial, preferences: { ...initial.preferences } } };
  return {
    get current() {
      return state.current;
    },
    async load() {
      return state.current;
    },
    async remember(name, preferences) {
      state.current = mergeProfile(state.current, name, preferences);
      return state.current;
    },
    async forget() {
      state.current = { name: null, preferences: {} };
    },
  };
}

/** Baza wiedzy w pamięci: do testów i ewaluacji (dopasowanie po wspólnych słowach). */
export function memoryKnowledge(documents: { tytul: string; tresc: string }[] = []): KnowledgeStore {
  return {
    async search(question) {
      const words = new Set(question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3));
      return documents
        .map((doc) => {
          const hits = doc.tresc.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => words.has(word)).length;
          return { tytul: doc.tytul, tresc: doc.tresc, podobienstwo: hits ? Math.min(1, 0.5 + hits / 10) : 0 };
        })
        .filter((chunk) => chunk.podobienstwo > 0)
        .sort((a, b) => b.podobienstwo - a.podobienstwo)
        .slice(0, 3);
    },
  };
}
