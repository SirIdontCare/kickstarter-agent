import { AutomationModelError, reactToEvent, validateEvent } from "@/agent/briefing";
import { isModelConfigured } from "@/agent/model";
import { eventSeen, logAutomationUsage, saveBriefing } from "@/lib/briefings";
import { jsonError } from "@/lib/http";
import { hasMachineSecret } from "@/lib/machine";

// POST /api/webhook { event_id, type, data }: reakcja agenta na zdarzenie z innego systemu (lekcja 9).
// Dostęp: Authorization: Bearer <WEBHOOK_SECRET>. To samo event_id drugi raz = powtórka:
// bez modelu i bez nowego wpisu (pilnuje tego też unikalny indeks w bazie).

export const maxDuration = 60;

export async function POST(req: Request) {
  if (!hasMachineSecret(req, "WEBHOOK_SECRET")) return jsonError(401, "Brak dostępu.");
  const checked = validateEvent(await req.json().catch(() => null));
  if ("error" in checked) return jsonError(400, checked.error);
  const { event } = checked;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");

  try {
    if (await eventSeen(event.event_id)) return Response.json({ status: "powtorka" });
    const draft = await reactToEvent(event, new Date());
    const saved = await saveBriefing(draft, { eventId: event.event_id, eventType: event.type });
    return Response.json(saved.created ? { status: "ok", id: saved.id } : { status: "powtorka" });
  } catch (error) {
    if (error instanceof AutomationModelError) await logAutomationUsage("webhook", error.usage);
    console.error("Webhook się nie udał:", error);
    return jsonError(502, "Nie udało się obsłużyć zdarzenia.");
  }
}
