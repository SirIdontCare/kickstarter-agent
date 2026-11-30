import { jsonError } from "@/lib/http";
import { hasMachineSecret } from "@/lib/machine";
import { runMorningBriefing } from "@/lib/morning";

// GET /api/cron/morning: poranny briefing z harmonogramu Vercel Cron (lekcja 9, web/vercel.json).
// Dostęp: nagłówek Authorization: Bearer <CRON_SECRET>. Vercel dodaje go sam.
// Endpoint wykonuje się przy każdym wywołaniu: w Next.js 16 GET jest dynamiczny domyślnie
// (od wersji 15), a czytanie nagłówków i tak wyklucza pamięć podręczną.

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!hasMachineSecret(req, "CRON_SECRET")) return jsonError(401, "Brak dostępu.");
  // Vercel Cron dodaje nagłówek x-vercel-cron-schedule; bez niego to wywołanie ręczne (np. npm run briefing:test).
  const trigger = req.headers.get("x-vercel-cron-schedule") ? "cron" : "reczny";
  try {
    const result = await runMorningBriefing(trigger);
    console.log(`Briefing: wyzwalacz ${result.trigger}, status ${result.status}, ${result.godzina}, ${result.message}`);
    return Response.json(result);
  } catch (error) {
    console.error("Briefing się nie udał:", error);
    return jsonError(502, "Nie udało się utworzyć briefingu.");
  }
}
