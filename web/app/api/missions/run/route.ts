import { MODEL_ID } from "@/agent/config";
import { MISSIONS, MissionInputError, defaultMissionContext, validateMissionInput } from "@/agent/missions";
import { isModelConfigured } from "@/agent/model";
import { limitBlock, requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { logUsage } from "@/lib/limits";

// POST /api/missions/run { missionId, input }: uruchamia misję i zwraca wynik (lekcja 8).
// Niczego nie zapisuje w bazie (poza zużyciem) i niczego nie wysyła.

export const maxDuration = 60;

export async function POST(req: Request) {
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");

  const body = (await req.json().catch(() => null)) as { missionId?: unknown; input?: unknown } | null;
  const mission = MISSIONS.find((item) => item.id === body?.missionId);
  if (!mission) return jsonError(400, "Nie ma takiej misji.");

  let input: Record<string, string>;
  try {
    input = validateMissionInput(mission, body?.input);
  } catch (error) {
    if (error instanceof MissionInputError) return jsonError(400, error.message);
    throw error;
  }

  const blocked = await limitBlock(auth);
  if (blocked) return blocked;

  const ctx = defaultMissionContext();
  const meter = ctx.meter ?? { inputTokens: 0, outputTokens: 0 };
  let modelCalled = true;
  try {
    const { wynik } = await mission.run(input, ctx);
    return Response.json({ missionId: mission.id, wykonano: new Date().toISOString(), wynik });
  } catch (error) {
    if (error instanceof MissionInputError) {
      modelCalled = false; // błąd w danych, zanim zawołaliśmy model
      return jsonError(400, error.message);
    }
    console.error(`Misja ${mission.id} się nie udała:`, error);
    return jsonError(502, "Misja się nie udała. Spróbuj ponownie za chwilę.");
  } finally {
    // Zużycie zapisujemy zawsze, także po nieudanej misji: to, co zdążyło się zużyć,
    // a gdy model nie podał liczb, szacunek (ok. 4 znaki na token).
    if (modelCalled) {
      const spent =
        meter.inputTokens || meter.outputTokens ? meter : { inputTokens: Math.ceil(JSON.stringify(input).length / 4), outputTokens: 0 };
      await logUsage(auth.db, { kind: "mission", model: MODEL_ID, ...spent }).catch((error) => console.error(error));
    }
  }
}
