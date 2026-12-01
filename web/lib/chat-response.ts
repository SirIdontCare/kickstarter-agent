import {
  ToolChoiceViolationError,
  consumeStream,
  createAgentUIStream,
  createIdGenerator,
  createUIMessageStreamResponse,
  type StreamTextTransform,
  type ToolSet,
  type UIMessage,
  type UIMessageChunk,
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

export const AGENT_ERROR = "Agent nie odpowiedział. Spróbuj ponownie za chwilę.";

/** Ten sam komunikat co w wersji Python, gdy agent przekroczy limit kroków (python/app/routes/chat.py). */
export const AGENT_LIMIT_ERROR =
  "Agent przerwał pracę: ta odpowiedź wymagałaby zbyt wielu kroków. Spróbuj prościej sformułować prośbę.";

/**
 * Filtr wyjścia na żywo: każdy kawałek tekstu przechodzi przez strażnika (agent/security.ts),
 * który przepuszcza tekst z opóźnieniem i odcina resztę po wykryciu zakazanej treści.
 * Dane, z którymi agent woła narzędzia, też są widoczne (np. na karcie zatwierdzania),
 * więc sprawdzamy je w całości, zanim trafią do przeglądarki; kawałków na żywo nie wysyłamy.
 * Wyniki narzędzi sprawdza osobny filtr (toolOutputGuard), dopiero na drodze do przeglądarki.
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

/**
 * Filtr wyników narzędzi na drodze do przeglądarki (karta narzędzia w czacie). Wynik narzędzia
 * potrafi powtórzyć to, o co prosił model (np. „Nie znalazłem hasła …”), więc zakazany tekst
 * zastępujemy komunikatem. Model dostaje wynik bez zmian: ten filtr działa dopiero za pętlą agenta,
 * tak jak w wersji Python. Na końcu strumienia (flush) przekazuje wszystkie blokady do dziennika.
 */
export function toolOutputGuard(
  instructions: string,
  onBlocked: (reason: string) => void,
  onDone: () => Promise<void>,
): TransformStream<UIMessageChunk, UIMessageChunk> {
  return new TransformStream({
    transform(chunk, controller) {
      if (chunk.type === "tool-output-available") {
        const { data, reason } = sanitizeToolData(chunk.output, instructions, "wynik narzędzia");
        if (reason) onBlocked(reason);
        controller.enqueue(reason ? { ...chunk, output: data } : chunk);
        return;
      }
      if (chunk.type === "tool-output-error") {
        // Błąd narzędzia (np. błędne dane od modelu) potrafi zacytować te dane.
        const { data, reason } = sanitizeToolData(chunk.errorText, instructions, "wynik narzędzia");
        if (reason) onBlocked(reason);
        controller.enqueue(reason ? { ...chunk, errorText: String(data) } : chunk);
        return;
      }
      controller.enqueue(chunk);
    },
    flush: onDone,
  });
}

/** Zapisana rozmowa ma to, co zobaczyła przeglądarka: wyniki i błędy narzędzi po filtrze. */
export function sanitizeSavedToolOutputs<M extends UIMessage>(messages: M[], instructions: string): M[] {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    const parts = message.parts.map((part) => {
      if (!part.type.startsWith("tool-") && part.type !== "dynamic-tool") return part;
      let cleaned = part as typeof part & { output?: unknown; errorText?: unknown };
      if (cleaned.output !== undefined) {
        const { data, reason } = sanitizeToolData(cleaned.output, instructions, "wynik narzędzia");
        if (reason) cleaned = { ...cleaned, output: data };
      }
      if (typeof cleaned.errorText === "string") {
        const { data, reason } = sanitizeToolData(cleaned.errorText, instructions, "wynik narzędzia");
        if (reason) cleaned = { ...cleaned, errorText: String(data) };
      }
      return cleaned as typeof part;
    });
    return { ...message, parts } as M;
  });
}

export async function agentChatResponse(agent: Agent, messages: UIMessage[], hooks: ChatResponseHooks) {
  let inputTokens = 0;
  let outputTokens = 0;
  const blocks: string[] = [];

  const stream = await createAgentUIStream({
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
    onError: (error) => {
      console.error("Błąd agenta:", error);
      // Model zawołał narzędzie w ostatnim kroku mimo zakazu (agent.ts: mustAnswerNow): to koniec
      // dozwolonych kroków, a nie awaria, więc mówimy to wprost (jak wersja Python).
      return ToolChoiceViolationError.isInstance(error) ? AGENT_LIMIT_ERROR : AGENT_ERROR;
    },
    // Zapis rozmowy i zużycia: raz, po zakończeniu całej odpowiedzi.
    onEnd: async ({ messages: allMessages }) => {
      try {
        await hooks.onSaved(sanitizeSavedToolOutputs(allMessages, INSTRUCTIONS));
      } catch (error) {
        console.error("Nie udało się zapisać rozmowy:", error);
      }
      try {
        await hooks.onUsage({ inputTokens, outputTokens });
      } catch (error) {
        console.error("Nie udało się zapisać zużycia:", error);
      }
    },
  });

  // Blokady (tekst, dane i wyniki narzędzi) trafiają do dziennika, gdy przez filtr przejdzie ostatni kawałek.
  const guarded = stream.pipeThrough(
    toolOutputGuard(
      INSTRUCTIONS,
      (reason) => blocks.push(reason),
      async () => {
        for (const reason of blocks) await hooks.onBlocked?.(reason).catch(() => undefined);
      },
    ),
  );
  // Odpowiedź ma powstać do końca i zapisać się nawet wtedy, gdy ktoś zamknie kartę.
  return createUIMessageStreamResponse({ stream: guarded, consumeSseStream: consumeStream });
}
