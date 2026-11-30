import { securityOverview } from "@/lib/admin-stats";
import { requireAdmin } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { ADMIN_DB_MISSING, isAdminDbConfigured } from "@/lib/supabase-admin";

// GET /api/admin/security: zdarzenia bezpieczeństwa, alerty i top użytkowników dziś (lekcja 10).

export async function GET() {
  const { response } = await requireAdmin();
  if (response) return response;
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);
  try {
    return Response.json(await securityOverview());
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się wczytać panelu bezpieczeństwa. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}
