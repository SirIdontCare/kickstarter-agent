import { dashboard } from "@/lib/admin-stats";
import { requireAdmin } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { ADMIN_DB_MISSING, isAdminDbConfigured } from "@/lib/supabase-admin";

// GET /api/admin/dashboard?days=7|30: użytkownicy, rozmowy, tokeny i koszty dzień po dniu (lekcja 11).

export async function GET(req: Request) {
  const { response } = await requireAdmin();
  if (response) return response;
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);
  const days = new URL(req.url).searchParams.get("days") === "30" ? 30 : 7;
  try {
    return Response.json(await dashboard(days));
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się wczytać panelu. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}
