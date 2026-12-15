"""AGENT = model + instrukcje + narzędzia + zasady pętli (lekcja 4: ReAct).

Odpowiednik web/agent/agent.ts. Pydantic AI sam prowadzi pętlę: model myśli, woła narzędzie,
czyta wynik i decyduje, co dalej, aż odpowie tekstem albo dojdzie do limitu.

Agent jest jeden na cały serwer, a to, co dotyczy konkretnej osoby, dostaje przy każdym
uruchomieniu: zależności (deps: jej notatki, profil, baza wiedzy) i profil w instrukcjach
(instructions=profile_instructions(profile), patrz routes/chat.py).

output_type=[str, DeferredToolRequests]: agent kończy albo zwykłą odpowiedzią,
albo prośbą o zatwierdzenie narzędzia (requires_approval=True w tools.py).
"""

from collections.abc import Callable
from dataclasses import dataclass

from pydantic_ai import Agent, DeferredToolRequests, RunContext, UsageLimits
from pydantic_ai.capabilities import AbstractCapability, NativeTool
from pydantic_ai.native_tools import WebSearchTool
from pydantic_ai.settings import ModelSettings

from .config import MAX_STEPS, MAX_TOKENS_PER_REPLY, MAX_WEB_SEARCHES_PER_REPLY, MODEL_ID
from .instructions import INSTRUCTIONS
from .research import searches_used
from .tools import TOOLS, AgentDeps, wyszukiwanie


def token_budget_reached(ctx: RunContext[AgentDeps]) -> bool:
    """Suma tokenów wszystkich dotychczasowych kroków tej odpowiedzi doszła do MAX_TOKENS_PER_REPLY."""
    return ctx.usage.total_tokens >= MAX_TOKENS_PER_REPLY


def must_answer_now(ctx: RunContext[AgentDeps]) -> bool:
    """Czy to ostatni krok tej odpowiedzi: ostatni dozwolony (MAX_STEPS) albo budżet tokenów się wyczerpał.
    Wtedy model nie może wołać narzędzi, więc odpowiada tekstem z tym, co zdążył ustalić
    (jak prepareStep w web/agent/agent.ts)."""
    return ctx.usage.requests >= MAX_STEPS - 1 or token_budget_reached(ctx)


@dataclass
class TextOnLastStep(AbstractCapability[AgentDeps]):
    """W ostatnim kroku (must_answer_now) model nie może wołać narzędzi (tool_choice="none"), więc odpowiedź
    zawsze kończy się tekstem, a nie samą kartą narzędzia. Opisy narzędzi zostają w zapytaniu: część
    dostawców odrzuca rozmowę z wywołaniami narzędzi, gdy w zapytaniu nie ma ich opisu."""

    def get_model_settings(self) -> Callable[[RunContext[AgentDeps]], ModelSettings]:
        def settings(ctx: RunContext[AgentDeps]) -> ModelSettings:
            return ModelSettings(tool_choice="none") if must_answer_now(ctx) else ModelSettings()

        return settings


def search_unless_last_step(ctx: RunContext[AgentDeps]) -> WebSearchTool | None:
    """Wyszukiwanie w internecie nie w ostatnim kroku i nie po wyczerpaniu limitu wyszukań tej odpowiedzi
    (MAX_WEB_SEARCHES_PER_REPLY): każde wyszukanie kosztuje. Agent pracuje wtedy dalej bez wyszukiwarki."""
    if must_answer_now(ctx) or searches_used(ctx.messages, ctx.run_id) >= MAX_WEB_SEARCHES_PER_REPLY:
        return None
    return wyszukiwanie(ctx)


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
        NativeTool(search_unless_last_step),
        # Przed każdym krokiem: czy to jeszcze nie ostatni krok i czy mieści się w budżecie tokenów.
        TextOnLastStep(),
    ],
    # Model łączy się dopiero przy pierwszej rozmowie: testy i serwer startują bez klucza.
    defer_model_check=True,
)

USAGE_LIMITS = UsageLimits(request_limit=MAX_STEPS)
"""Bezpiecznik: najwyżej MAX_STEPS wywołań modelu na jedną odpowiedź. Ostatni krok i tak jest bez narzędzi
(must_answer_now), więc ten limit przerywa pracę (UsageLimitExceeded, komunikat w czacie) tylko wtedy,
gdy model mimo to próbuje wołać narzędzia."""
