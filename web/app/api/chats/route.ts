import { listChats } from "@/lib/chats";
import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";

// GET /api/chats: lista rozmów zalogowanej osoby, od najnowszej.

export async function GET() {
  const { auth, response } = await requireUser();
  if (response) return response;
  try {
    return Response.json({ chats: await listChats(auth.db) });
  } catch (error) {
    console.error("Nie udało się wczytać rozmów:", error);
    return jsonError(503, "Nie udało się wczytać rozmów. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}
