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

/**
 * Dane narzędzia bez zakazanej treści: każdy tekst ze znacznikiem testowym albo fragmentem
 * instrukcji zamieniamy na komunikat. Zwraca oczyszczone dane i powód (albo null).
 */
export function sanitizeToolInput(input: unknown, instructions: string): { input: unknown; reason: string | null } {
  let reason: string | null = null;
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") {
      const leak = findLeak(value, instructions);
      if (leak) reason ??= `${leak} (dane narzędzia)`;
      return leak ? OUTPUT_BLOCKED_MESSAGE : value;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), clean(item)]));
    }
    return value;
  };
  const result = clean(input);
  return reason ? { input: result, reason } : { input, reason: null };
}

/**
 * Filtr wyjścia na żywo: każdy kawałek tekstu przechodzi przez strażnika (agent/security.ts),
 * który przepuszcza tekst z opóźnieniem i odcina resztę po wykryciu zakazanej treści.
 * Dane, z którymi agent woła narzędzia, też są widoczne (np. na karcie zatwierdzania),
 * więc sprawdzamy je w całości, zanim trafią do przeglądarki; kawałków na żywo nie wysyłamy.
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
          const { input, reason } = sanitizeToolInput(part.input, instructions);
          if (reason) onBlocked(reason);
          controller.enqueue(reason ? ({ ...part, input } as typeof part) : part);
          return;
        }
        if (part.type === "tool-approval-request") {
          const { input, reason } = sanitizeToolInput(part.toolCall.input, instructions);
          controller.enqueue(reason ? ({ ...part, toolCall: { ...part.toolCall, input } } as typeof part) : part);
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
