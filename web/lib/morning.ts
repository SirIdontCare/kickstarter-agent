import "server-only";
import { AutomationModelError, createMorningBriefing, polishTime, type Trigger } from "@/agent/briefing";
import { TIME_ZONE } from "@/agent/config";
import { dzisiaj } from "@/agent/sources";
import { hasCronBriefing, logAutomationUsage, saveBriefing } from "./briefings";

// Uruchomienie porannego briefingu (cron albo ręcznie z panelu). Wynik do logów i odpowiedzi.

export type MorningResult = { trigger: Trigger; status: string; godzina: string; created: boolean; message: string };

export async function runMorningBriefing(trigger: Trigger, now: Date = new Date()): Promise<MorningResult> {
  const godzina = polishTime(now);
  // Harmonogram bywa wywołany dwa razy: drugi raz tego samego dnia nie płacimy za model.
  if (trigger === "cron" && (await hasCronBriefing(dzisiaj(TIME_ZONE, now)))) {
    return { trigger, status: "ok", godzina, created: false, message: "Briefing z crona na dziś już jest." };
  }
  let draft;
  try {
    draft = await createMorningBriefing(trigger, now);
  } catch (error) {
    if (error instanceof AutomationModelError) await logAutomationUsage("briefing", error.usage);
    throw error;
  }
  const saved = await saveBriefing(draft);
  return {
    trigger,
    status: draft.status,
    godzina,
    created: saved.created,
    message: saved.created ? "Briefing zapisany." : "Briefing z crona na dziś już jest.",
  };
}
