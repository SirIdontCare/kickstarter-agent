import {
  ToolLoopAgent,
  isStepCount,
  type InferAgentUIMessage,
  type LanguageModel,
  type LanguageModelUsage,
} from "ai";
import { MAX_STEPS, MAX_TOKENS_PER_REPLY } from "./config";
import { INSTRUCTIONS } from "./instructions";
import { chatModel } from "./model";
import { searchBudgetSpent } from "./search-budget";
import { TOOL_APPROVAL, createTools, type AgentDeps } from "./tools";

// ============================================================
// AGENT = model + instrukcje + narzędzia + zasady pętli (lekcja 4: ReAct).
// ToolLoopAgent sam prowadzi pętlę: model myśli, woła narzędzie, czyta wynik
// i decyduje, co dalej, aż odpowie tekstem albo dojdzie do limitu.
// Agent powstaje przy każdym zapytaniu, bo narzędzia i profil dotyczą
// konkretnej zalogowanej osoby (deps, instructions).
// ============================================================

/** Suma tokenów wszystkich dotychczasowych kroków tej odpowiedzi. */
export function tokensUsed(steps: { usage: LanguageModelUsage }[]): number {
  return steps.reduce((sum, step) => sum + (step.usage.totalTokens ?? 0), 0);
}

/**
 * Czy to ostatni krok tej odpowiedzi: ostatni dozwolony (MAX_STEPS) albo budżet tokenów się wyczerpał.
 * Wtedy model nie może już wołać narzędzi, więc odpowiada tekstem z tym, co zdążył ustalić.
 */
export function mustAnswerNow(stepNumber: number, steps: { usage: LanguageModelUsage }[]): boolean {
  return stepNumber >= MAX_STEPS - 1 || tokensUsed(steps) >= MAX_TOKENS_PER_REPLY;
}

export type AgentOptions = {
  model?: LanguageModel;
  /** Pełne instrukcje (stała część + profil osoby, agent/instructions.ts: instructionsFor). */
  instructions?: string;
};

export function createAgent(deps: AgentDeps, options: AgentOptions = {}) {
  const tools = createTools(deps);
  // Narzędzia, które model zna w ostatnim kroku (bez wyszukiwania, które kosztuje nawet bez wywołania):
  // część dostawców odrzuca rozmowę z wywołaniami narzędzi, gdy w zapytaniu nie ma ich opisu.
  const lastStepTools = Object.keys(tools).filter((name) => name !== "wyszukiwanie") as (keyof typeof tools)[];
  return new ToolLoopAgent({
    model: options.model ?? chatModel(),
    instructions: options.instructions ?? INSTRUCTIONS,
    tools,
    toolApproval: TOOL_APPROVAL,
    // Ostatni krok bez narzędzi: odpowiedź zawsze kończy się tekstem, a nie samą kartą narzędzia.
    // Po wyczerpaniu limitu wyszukań (MAX_WEB_SEARCHES_PER_REPLY) agent pracuje dalej bez wyszukiwarki.
    prepareStep: ({ stepNumber, steps }) => {
      if (mustAnswerNow(stepNumber, steps)) return { activeTools: lastStepTools, toolChoice: "none" };
      if (searchBudgetSpent(steps)) return { activeTools: lastStepTools };
      return undefined;
    },
    // Bezpiecznik: najwyżej MAX_STEPS kroków (gdyby model mimo wszystko zawołał narzędzie).
    stopWhen: isStepCount(MAX_STEPS),
  });
}

/** Typ wiadomości w czacie, razem z narzędziami tego agenta. Używa go interfejs i zapis rozmów. */
export type AgentUIMessage = InferAgentUIMessage<ReturnType<typeof createAgent>>;
