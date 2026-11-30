"""AGENT = model + instrukcje + narzędzia + zasady pętli (lekcja 4: ReAct).

Odpowiednik web/agent/agent.ts. Pydantic AI sam prowadzi pętlę: model myśli, woła narzędzie,
czyta wynik i decyduje, co dalej, aż odpowie tekstem albo dojdzie do limitu.

Agent jest jeden na cały serwer, a to, co dotyczy konkretnej osoby, dostaje przy każdym
uruchomieniu: zależności (deps: jej notatki, profil, baza wiedzy) i profil w instrukcjach
(instructions=profile_instructions(profile), patrz routes/chat.py).

output_type=[str, DeferredToolRequests]: agent kończy albo zwykłą odpowiedzią,
albo prośbą o zatwierdzenie narzędzia (requires_approval=True w tools.py).
"""

from pydantic_ai import Agent, DeferredToolRequests, RunContext, UsageLimits
from pydantic_ai.capabilities import NativeTool, PrepareTools
from pydantic_ai.native_tools import WebSearchTool
from pydantic_ai.tools import ToolDefinition

from .config import MAX_STEPS, MAX_TOKENS_PER_REPLY, MODEL_ID
from .instructions import INSTRUCTIONS
from .tools import TOOLS, AgentDeps, wyszukiwanie


def token_budget_reached(ctx: RunContext[AgentDeps]) -> bool:
    """Suma tokenów wszystkich dotychczasowych kroków tej odpowiedzi doszła do MAX_TOKENS_PER_REPLY."""
    return ctx.usage.total_tokens >= MAX_TOKENS_PER_REPLY


def tools_within_budget(ctx: RunContext[AgentDeps], tool_defs: list[ToolDefinition]) -> list[ToolDefinition]:
    """Po wyczerpaniu budżetu tokenów model nie dostaje narzędzi, więc kończy odpowiedzią tekstem.
    Odpowiedź nie przepada (w wersji web pętlę kończy stopWhen: tokenBudgetReached)."""
    return [] if token_budget_reached(ctx) else tool_defs


def search_within_budget(ctx: RunContext[AgentDeps]) -> WebSearchTool | None:
    """Wyszukiwanie w internecie też tylko w ramach budżetu (każde wyszukanie kosztuje)."""
    return None if token_budget_reached(ctx) else wyszukiwanie(ctx)


agent = Agent(
    # "openrouter:" + nazwa modelu. Klucz Pydantic AI bierze sam ze zmiennej OPENROUTER_API_KEY.
    f"openrouter:{MODEL_ID}",
    # Stała część instrukcji. Profil osoby dochodzi przy każdym uruchomieniu (instructions=...).
    instructions=INSTRUCTIONS,
    deps_type=AgentDeps,
    output_type=[str, DeferredToolRequests],
    tools=TOOLS,
    capabilities=[
        # Wyszukiwanie w internecie wykonuje OpenRouter; włącza je AgentDeps.web_search.
        NativeTool(search_within_budget),
        # Przed każdym krokiem: czy odpowiedź mieści się jeszcze w budżecie tokenów.
        PrepareTools(tools_within_budget),
    ],
    # Model łączy się dopiero przy pierwszej rozmowie: testy i serwer startują bez klucza.
    defer_model_check=True,
)

USAGE_LIMITS = UsageLimits(request_limit=MAX_STEPS)
"""Koniec pętli: najwyżej MAX_STEPS wywołań modelu na jedną odpowiedź. Po przekroczeniu Pydantic AI
przerywa pracę (UsageLimitExceeded), a czat pokazuje komunikat. Budżet tokenów (MAX_TOKENS_PER_REPLY)
pilnuje tools_within_budget: nie przerywa odpowiedzi, tylko zabiera narzędzia."""
