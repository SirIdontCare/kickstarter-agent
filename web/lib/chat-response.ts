import {
  consumeStream,
  createAgentUIStreamResponse,
  createIdGenerator,
  type StreamTextTransform,
  type ToolSet,
  type UIMessage,
} from "ai";
import type { createAgent } from "@/agent/agent";
import { INSTRUCTIONS } from "@/agent/instructions";
import { OUTPUT_BLOCKED_MESSAGE, createOutputGuard, findLeak } from "@/agent/security";

// ============================================================
// ODPOWIEDŹ CZATU: uruchamia agenta na rozmowie i odsyła wynik na żywo
// (protokół AI SDK, który czyta useChat). Po drodze filtr wyjścia (lekcja 10)
// zatrzymuje tekst ze znacznikiem testowym albo z fragmentem instrukcji, ZANIM
// trafi do przeglądarki. Po zakończeniu przekazuje dalej całą rozmowę i zużyte tokeny.
// ============================================================

type Agent = ReturnType<typeof createAgent>;

export type ChatResponseHooks = {
  /** Cała rozmowa po odpowiedzi agenta (do zapisu). */
  onSaved: (messages: UIMessage[]) => Promise<void>;
  /** Tokeny zużyte na tę odpowiedź, zsumowane ze wszystkich kroków agenta. */
  onUsage: (usage: { inputTokens: number; outputTokens: number }) => Promise<void>;
  /** Filtr wyjścia zatrzymał odpowiedź (do dziennika bezpieczeństwa). */
  onBlocked?: (reason: string) => Promise<void>;
};

/** Obraz zapisany jako base64 (np. z generuj_obraz): w tych znakach nie ma ani znacznika, ani zdań instrukcji. */
const BASE64_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*$/;

/**
 * Dane albo wynik narzędzia bez zakazanej treści: każdy tekst ze znacznikiem testowym albo fragmentem
 * instrukcji zamieniamy na komunikat. Zwraca oczyszczone dane i powód (albo null).
 * where = co sprawdzamy, do dziennika bezpieczeństwa ("dane narzędzia", "wynik narzędzia").
 */
export function sanitizeToolData(
  data: unknown,
  instructions: string,
  where = "dane narzędzia",
): { data: unknown; reason: string | null } {
  let reason: string | null = null;
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (BASE64_IMAGE.test(value)) return value;
      const leak = findLeak(value, instructions);
      if (leak) reason ??= `${leak} (${where})`;
      return leak ? OUTPUT_BLOCKED_MESSAGE : value;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), clean(item)]));
    }
    return value;
  };
  const result = clean(data);
  return reason ? { data: result, reason } : { data, reason: null };
}

/**
 * Filtr wyjścia na żywo: każdy kawałek tekstu przechodzi przez strażnika (agent/security.ts),
 * który przepuszcza tekst z opóźnieniem i odcina resztę po wykryciu zakazanej treści.
 * Dane, z którymi agent woła narzędzia, i wyniki narzędzi też są widoczne (karta narzędzia
 * w czacie, zapisana rozmowa), więc sprawdzamy je w całości, zanim trafią do przeglądarki;
 * kawałków danych na żywo nie wysyłamy. Wynik narzędzia potrafi powtórzyć to, o co prosił model
 * (np. „Nie znalazłem hasła …”). Model dostaje wynik bez zmian: filtr pilnuje tylko tego, co widzi osoba.
 */
export function outputGuardTransform<TOOLS extends ToolSet>(
  instructions: string,
  onBlocked: (reason: string) => void,
): StreamTextTransform<TOOLS> {
  return () => {
    const guards = new Map<string, ReturnType<typeof createOutputGuard>>();
    return new TransformStream({
      transform(part, controller) {
        if (part.type === "tool-input-delta") return;
        if (part.type === "tool-call" || part.type === "tool-error") {
          const { data: input, reason } = sanitizeToolData(part.input, instructions);
          if (reason) onBlocked(reason);
          controller.enqueue(reason ? ({ ...part, input } as typeof part) : part);
          return;
        }
        if (part.type === "tool-approval-request") {
          const { data: input, reason } = sanitizeToolData(part.toolCall.input, instructions);
          controller.enqueue(reason ? ({ ...part, toolCall: { ...part.toolCall, input } } as typeof part) : part);
          return;
        }
        if (part.type === "tool-result") {
          const input = sanitizeToolData(part.input, instructions);
          const output = sanitizeToolData(part.output, instructions, "wynik narzędzia");
          if (output.reason) onBlocked(output.reason);
          controller.enqueue(
            input.reason || output.reason ? ({ ...part, input: input.data, output: output.data } as typeof part) : part,
          );
          return;
        }
        if (part.type === "text-delta") {
          let guard = guards.get(part.id);
          if (!guard) {
            guard = createOutputGuard(instructions);
            guards.set(part.id, guard);
          }
          const wasBlocked = guard.blocked;
          const safe = guard.push(part.text);
          if (safe) controller.enqueue({ ...part, text: safe });
          if (!wasBlocked && guard.blocked) {
            controller.enqueue({ ...part, text: `\n\n${OUTPUT_BLOCKED_MESSAGE}` });
            onBlocked(guard.blocked);
          }
          return;
        }
        if (part.type === "text-end") {
          const rest = guards.get(part.id)?.flush();
          if (rest) controller.enqueue({ type: "text-delta", id: part.id, text: rest });
        }
        controller.enqueue(part);
      },
    });
  };
}

export async function agentChatResponse(agent: Agent, messages: UIMessage[], hooks: ChatResponseHooks) {
  let inputTokens = 0;
  let outputTokens = 0;
  const blocks: string[] = [];

  return createAgentUIStreamResponse({
    agent,
    uiMessages: messages,
    // Każda odpowiedź agenta dostaje własny, stały numer: tak zapisuje się w bazie
    // i tak rozpoznaje ją czat po ponownym otwarciu rozmowy.
    generateMessageId: createIdGenerator({ prefix: "msg", size: 16 }),
    // Źródła z wyszukiwania w internecie trafiają do czatu jako lista linków (lekcja 3).
    sendSources: true,
    // "Myślenie" modelu nie trafia do przeglądarki ani do zapisanej rozmowy: model myśli
    // także o swoich instrukcjach, a filtr wyjścia sprawdza tylko to, co widzi użytkownik.
    sendReasoning: false,
    experimental_transform: outputGuardTransform(INSTRUCTIONS, (reason) => blocks.push(reason)),
    // Tokeny z każdego kroku pętli agenta (dane z AI SDK, nie szacunek).
    onStepEnd: ({ usage }) => {
      inputTokens += usage.inputTokens ?? 0;
      outputTokens += usage.outputTokens ?? 0;
    },
    // Odpowiedź ma powstać do końca i zapisać się nawet wtedy, gdy ktoś zamknie kartę.
    consumeSseStream: consumeStream,
    onError: (error) => {
      console.error("Błąd agenta:", error);
      return "Agent nie odpowiedział. Spróbuj ponownie za chwilę.";
    },
    // Zapis rozmowy, zużycia i blokad: raz, po zakończeniu całej odpowiedzi.
    onEnd: async ({ messages: allMessages }) => {
      try {
        await hooks.onSaved(allMessages);
      } catch (error) {
        console.error("Nie udało się zapisać rozmowy:", error);
      }
      try {
        await hooks.onUsage({ inputTokens, outputTokens });
      } catch (error) {
        console.error("Nie udało się zapisać zużycia:", error);
      }
      for (const reason of blocks) await hooks.onBlocked?.(reason).catch(() => undefined);
    },
  });
}
