import { isModelConfigured } from "@/agent/model";
import { requireAdmin } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { runMorningBriefing } from "@/lib/morning";
import { ADMIN_DB_MISSING, isAdminDbConfigured } from "@/lib/supabase-admin";

// POST /api/briefings/run: briefing ręcznie, teraz (przycisk w panelu „Raporty”, tylko administrator).

export const maxDuration = 60;

export async function POST() {
  const { response } = await requireAdmin();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);
  try {
    return Response.json(await runMorningBriefing("reczny"));
  } catch (error) {
    console.error("Briefing się nie udał:", error);
    return jsonError(502, "Nie udało się utworzyć briefingu.");
  }
}
