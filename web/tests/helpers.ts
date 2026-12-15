import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { PageReader } from "@/agent/quarantine";
import type { AgentDeps } from "@/agent/tools";
import { fakeImages } from "@/lib/images";
import { memoryKnowledge, memoryNotes, memoryProfile } from "@/lib/memory-stores";

// Atrapy do testów: model, który nie łączy się z internetem, i magazyny danych w pamięci.
// Testy sprawdzają nasz kod, a nie mądrość modelu. To robią ewaluacje: npm run evals.

export const FIXED_NOW = new Date("2026-11-30T15:00:00Z"); // poniedziałek, 16:00 w Polsce

type Content =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string };

export const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** Model zwracający po kolei przygotowane odpowiedzi (generateText / agent.generate). */
export function mockModel(responses: Content[][]) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const content = responses[Math.min(call, responses.length - 1)];
      call += 1;
      const calledTool = content.some((part) => part.type === "tool-call");
      return { content, finishReason: { unified: calledTool ? "tool-calls" : "stop", raw: undefined }, usage, warnings: [] };
    },
  });
  return { model, calls: () => call };
}

/** Cały tekst zapytania wysłanego do modelu (instrukcje + wiadomości), do wyboru odpowiedzi w atrapie. */
export function promptText(prompt: unknown): string {
  return JSON.stringify(prompt);
}

/** Model, który wybiera odpowiedź (tekst albo JSON) zależnie od treści zapytania. */
export function routedModel(pick: (prompt: string) => string) {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => ({
      content: [{ type: "text", text: pick(promptText(prompt)) }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

/** Model strumieniowy, który odsyła podany tekst kawałkami (do testów filtra wyjścia). */
export function streamingTextModel(chunks: string[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start", id: "t1" },
          ...chunks.map((delta) => ({ type: "text-delta", id: "t1", delta })),
          { type: "text-end", id: "t1" },
          { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
        ] as never[],
      }),
    }),
  });
}

export const text = (value: string): Content => ({ type: "text", text: value });

export const toolCall = (toolName: string, input: object, toolCallId = `call-${toolName}`): Content => ({
  type: "tool-call",
  toolCallId,
  toolName,
  input: JSON.stringify(input),
});

/** Czytanie stron w testach: bez internetu (test, który go potrzebuje, podmienia deps.pages). */
export const noPages: PageReader = {
  async read() {
    return { blad: "Czytanie stron jest wyłączone w testach.", pobrano: "teraz" };
  },
};

/** Zależności agenta w pamięci: notatki, profil, baza wiedzy, obrazy, stała data. */
export function testDeps(options: { notes?: string[]; knowledge?: { tytul: string; tresc: string }[] } = {}) {
  const notes = memoryNotes(options.notes ?? []);
  const profile = memoryProfile();
  const deps: AgentDeps = {
    notes,
    profile,
    knowledge: memoryKnowledge(options.knowledge ?? []),
    images: fakeImages,
    pages: noPages,
    now: () => FIXED_NOW,
  };
  return { deps, notes, profile };
}
