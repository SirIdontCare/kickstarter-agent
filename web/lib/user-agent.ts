import "server-only";
import { createAgent } from "@/agent/agent";
import { instructionsFor } from "@/agent/instructions";
import type { AgentDeps, Profile } from "@/agent/tools";
import { openRouterImages } from "./images";
import { isAdminEmail } from "./admin";
import { knowledgeReader } from "./knowledge";
import { supabaseKnowledge } from "./knowledge-search";
import { supabaseNotes } from "./notes-db";
import { quarantinedPages } from "./page-reader";
import { supabaseProfile } from "./profile-db";
import type { Auth } from "./supabase-server";

// ============================================================
// AGENT ZALOGOWANEJ OSOBY: narzędzia pracują na jej danych (klient z RLS),
// a do instrukcji dołączamy jej profil (lekcja 5). Administrator szuka w bazie wiedzy
// także w dokumentach wewnętrznych (lib/knowledge.ts: knowledgeReader).
// ============================================================

export function userDeps(auth: Auth): AgentDeps {
  return {
    notes: supabaseNotes(auth.db),
    profile: supabaseProfile(auth.db),
    knowledge: supabaseKnowledge(auth.db, undefined, knowledgeReader(auth.db, isAdminEmail(auth.email))),
    images: openRouterImages(auth.db),
    pages: quarantinedPages(auth.db),
    now: () => new Date(),
    webSearch: true,
  };
}

export async function createUserAgent(auth: Auth) {
  const deps = userDeps(auth);
  let profile: Profile | null = null;
  try {
    profile = await deps.profile.load();
  } catch (error) {
    // Bez profilu agent działa dalej, tylko nic o osobie nie pamięta.
    console.error("Nie udało się wczytać profilu:", error);
  }
  return createAgent(deps, { instructions: instructionsFor(profile) });
}
