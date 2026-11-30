import { MODEL_ID } from "@/agent/config";
import { isModelConfigured } from "@/agent/model";
import { summarize, transcriptOf } from "@/agent/summary";
import { getChat, isChatId } from "@/lib/chats";
import { jsonError } from "@/lib/http";
import { limitBlock, requireUser } from "@/lib/guards";
import { logUsage } from "@/lib/limits";

// POST /api/summary { chatId }: podsumowanie zapisanej rozmowy jako obiekt
// { temat, najwazniejsze[], nastepne_kroki[] } (typowany wynik, agent/summary.ts).

export const maxDuration = 60;

export async function POST(req: Request) {
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");

  const body = (await req.json().catch(() => null)) as { chatId?: unknown } | null;
  if (!isChatId(body?.chatId)) return jsonError(400, "Nieprawidłowy numer rozmowy.");

  const blocked = await limitBlock(auth);
  if (blocked) return blocked;

  let chat;
  try {
    chat = await getChat(auth.db, body.chatId);
  } catch (error) {
    console.error("Nie udało się wczytać rozmowy:", error);
    return jsonError(503, "Nie udało się wczytać rozmowy.");
  }
  if (!chat) return jsonError(404, "Nie ma takiej rozmowy.");
  const transcript = transcriptOf(chat.messages);
  if (!transcript) return jsonError(400, "Ta rozmowa nie ma jeszcze treści do podsumowania.");

  try {
    const { summary, usage } = await summarize(transcript);
    await logUsage(auth.db, {
      kind: "summary",
      model: MODEL_ID,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
    }).catch((error) => console.error("Nie udało się zapisać zużycia:", error));
    return Response.json(summary);
  } catch (error) {
    console.error("Nie udało się podsumować rozmowy:", error);
    // Nieudana próba też kosztuje: zapisujemy szacunek (ok. 4 znaki na token), żeby działały limity.
    await logUsage(auth.db, {
      kind: "summary",
      model: MODEL_ID,
      inputTokens: Math.ceil(transcript.length / 4),
      outputTokens: 0,
    }).catch((logError) => console.error("Nie udało się zapisać zużycia:", logError));
    return jsonError(502, "Model nie zwrócił poprawnego podsumowania. Spróbuj ponownie.");
  }
}
