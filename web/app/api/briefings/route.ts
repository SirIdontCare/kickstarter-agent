import { listBriefings } from "@/lib/briefings";
import { requireAdmin } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { ADMIN_DB_MISSING, isAdminDbConfigured } from "@/lib/supabase-admin";

// GET /api/briefings: ostatnie briefingi i reakcje na zdarzenia (lekcja 9, tylko administrator).

export async function GET() {
  const { response } = await requireAdmin();
  if (response) return response;
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);
  try {
    return Response.json({ briefings: await listBriefings() });
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się wczytać briefingów. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}
