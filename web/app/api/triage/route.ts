import { MODEL_ID } from "@/agent/config";
import { isModelConfigured } from "@/agent/model";
import { MAX_EMAILS, MAX_EMAIL_CHARS, splitEmails, triageEmails } from "@/agent/triage";
import { limitBlock, requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { supabaseKnowledge } from "@/lib/knowledge-search";
import { logUsage } from "@/lib/limits";

// POST /api/triage { text }: sortuje maile i przygotowuje szkice odpowiedzi (lekcja 8).
// Niczego nie wysyła: szkice czyta i wysyła człowiek.

export const maxDuration = 60;

export async function POST(req: Request) {
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");

  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  const emails = typeof body?.text === "string" ? splitEmails(body.text) : [];
  if (emails.length === 0) return jsonError(400, "Wklej co najmniej jeden mail.");
  if (emails.length > MAX_EMAILS) return jsonError(400, `Najwyżej ${MAX_EMAILS} maili naraz.`);
  if (emails.some((email) => email.length > MAX_EMAIL_CHARS)) {
    return jsonError(400, `Jeden mail może mieć najwyżej ${MAX_EMAIL_CHARS} znaków.`);
  }

  const blocked = await limitBlock(auth);
  if (blocked) return blocked;

  const result = await triageEmails(emails, supabaseKnowledge(auth.db));
  await logUsage(auth.db, { kind: "triage", model: MODEL_ID, ...result.usage }).catch((error) => console.error(error));
  return Response.json({ wykonano: new Date().toISOString(), podsumowanie: result.podsumowanie, maile: result.maile });
}
