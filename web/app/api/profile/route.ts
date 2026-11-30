import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { supabaseProfile } from "@/lib/profile-db";

// GET /api/profile: co agent pamięta o zalogowanej osobie (lekcja 5).
// DELETE /api/profile: agent zapomina wszystko o tej osobie.

export async function GET() {
  const { auth, response } = await requireUser();
  if (response) return response;
  try {
    return Response.json(await supabaseProfile(auth.db).load());
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się wczytać profilu.");
  }
}

export async function DELETE() {
  const { auth, response } = await requireUser();
  if (response) return response;
  try {
    await supabaseProfile(auth.db).forget();
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się usunąć profilu.");
  }
}
