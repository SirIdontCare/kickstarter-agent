import { ToolLoopAgent, isStepCount, type InferAgentUIMessage, type LanguageModel, type StopCondition, type ToolSet } from "ai";
import { MAX_STEPS, MAX_TOKENS_PER_REPLY } from "./config";
import { INSTRUCTIONS } from "./instructions";
import { chatModel } from "./model";
import { TOOL_APPROVAL, createTools, type AgentDeps } from "./tools";

// ============================================================
// AGENT = model + instrukcje + narzędzia + zasady pętli (lekcja 4: ReAct).
// ToolLoopAgent sam prowadzi pętlę: model myśli, woła narzędzie, czyta wynik
// i decyduje, co dalej, aż odpowie tekstem albo dojdzie do limitu.
// Agent powstaje przy każdym zapytaniu, bo narzędzia i profil dotyczą
// konkretnej zalogowanej osoby (deps, instructions).
// ============================================================

/** Zatrzymaj pętlę, gdy suma tokenów wszystkich kroków przekroczy limit. */
export function tokenBudgetReached(limit: number): StopCondition<ToolSet> {
  return ({ steps }) => steps.reduce((sum, step) => sum + (step.usage.totalTokens ?? 0), 0) >= limit;
}

export type AgentOptions = {
  model?: LanguageModel;
  /** Pełne instrukcje (stała część + profil osoby, agent/instructions.ts: instructionsFor). */
  instructions?: string;
};

export function createAgent(deps: AgentDeps, options: AgentOptions = {}) {
  return new ToolLoopAgent({
    model: options.model ?? chatModel(),
    instructions: options.instructions ?? INSTRUCTIONS,
    tools: createTools(deps),
    toolApproval: TOOL_APPROVAL,
    // Koniec pętli: po MAX_STEPS krokach albo po przekroczeniu budżetu tokenów na odpowiedź.
    stopWhen: [isStepCount(MAX_STEPS), tokenBudgetReached(MAX_TOKENS_PER_REPLY)],
  });
}

/** Typ wiadomości w czacie, razem z narzędziami tego agenta. Używa go interfejs i zapis rozmów. */
export type AgentUIMessage = InferAgentUIMessage<ReturnType<typeof createAgent>>;
