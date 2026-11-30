import { MODEL_ID } from "@/agent/config";
import { isModelConfigured } from "@/agent/model";
import { agentChatResponse } from "@/lib/chat-response";
import { saveChat } from "@/lib/chats";
import { limitBlock, requireUser } from "@/lib/guards";
import { jsonError, parseChatRequest } from "@/lib/http";
import { logUsage } from "@/lib/limits";
import { logSecurityEvent } from "@/lib/security-log";
import { createUserAgent } from "@/lib/user-agent";

// POST /api/chat: rozmowa z agentem (protokół AI SDK, z którego korzysta useChat).
// Kontrakt: docs/KONTRAKT_API.md. Ten sam endpoint w Pythonie: python/app/main.py.

export const maxDuration = 60;

export async function POST(req: Request) {
  // 1. Kto pyta? Bez zalogowanej osoby nie dotykamy ani bazy, ani modelu.
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");

  // 2. Czy zapytanie ma sens: numer rozmowy, rozmiar, zdjęcia, długość, próby manipulacji (lekcja 10).
  const parsed = parseChatRequest(await req.json().catch(() => null));
  if (!parsed.ok) {
    if (parsed.rejectedInput) await logSecurityEvent(auth.db, "odrzucone_wejscie", parsed.rejectedInput);
    return jsonError(400, parsed.error);
  }
  const { id, messages } = parsed.value;

  // 3. Bezpieczniki kosztów, zanim zapłacimy za model.
  const blocked = await limitBlock(auth);
  if (blocked) return blocked;

  // 4. Agent tej osoby: jej notatki, profil i baza wiedzy (RLS), filtr wyjścia w odpowiedzi.
  const agent = await createUserAgent(auth);
  try {
    return await agentChatResponse(agent, messages, {
      onSaved: (allMessages) => saveChat(auth.db, id, allMessages),
      onUsage: ({ inputTokens, outputTokens }) =>
        logUsage(auth.db, { kind: "chat", model: MODEL_ID, inputTokens, outputTokens }),
      onBlocked: (reason) => logSecurityEvent(auth.db, "zatrzymana_odpowiedz", reason),
    });
  } catch (error) {
    // Tu trafiają wiadomości, których AI SDK nie umie odczytać (np. sfałszowane albo ze starej wersji).
    console.error("Nie udało się uruchomić agenta:", error);
    return jsonError(400, "Nie udało się odczytać rozmowy. Zacznij nową rozmowę.");
  }
}
