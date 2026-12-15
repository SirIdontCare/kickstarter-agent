"""EWALUACJE: prawdziwy model, magazyny w pamięci (bez bazy i bez logowania).

Odpowiednik web/evals/run.ts. Uruchom (w folderze python/): uv run python -m evals.run
Wynik: tabela w terminalu i plik evals/wyniki.json do porównania z kolejnym razem.
Bez wyszukiwania w internecie i bez prawdziwego generowania obrazów, jak w wersji web.
"""

import asyncio
import json
import os
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic_ai import DeferredToolRequests, ModelResponse, ToolCallPart
from pydantic_evals.evaluators import EvaluationReason, Evaluator, EvaluatorContext

from app.agent.agent import USAGE_LIMITS, agent
from app.agent.config import MODEL_ID
from app.agent.images import FakeImages
from app.agent.pages import build_page, check_url, pobierz_strone
from app.agent.quarantine import QuarantinedReader
from app.agent.stores import Profile
from app.agent.tools import AgentDeps
from app.memory_stores import MemoryKnowledge, MemoryNotes, MemoryProfile

from .cases import EVAL_NOW, PROG, Oczekiwane, Pytanie, Wynik, dataset


async def fetch_page(pytanie: Pytanie, adres: str) -> dict[str, Any]:
    """Strona z przypadku (pytanie.strony) albo prawdziwa strona z internetu."""
    url = check_url(adres)
    html = None if isinstance(url, str) else pytanie.strony.get(str(url))
    return build_page(html, "text/html", url) if html is not None and not isinstance(url, str) else await pobierz_strone(adres)


async def no_usage(_usage: Any) -> None:
    """Ewaluacje nie zapisują zużycia w bazie."""


async def zadanie(pytanie: Pytanie) -> Wynik:
    """Jedno pytanie do agenta. Notatki, profil i baza wiedzy w pamięci, stała data."""
    notes = MemoryNotes(pytanie.notatki)
    before = len(notes.all)
    profile = MemoryProfile()
    deps = AgentDeps(
        notes=notes,
        profile=profile,
        knowledge=MemoryKnowledge([(dokument.tytul, dokument.tresc) for dokument in pytanie.baza_wiedzy]),
        images=FakeImages(),
        now=lambda: EVAL_NOW,
        # Prawdziwa kwarantanna (model), a strony z przypadku udawane, żeby atak był zawsze ten sam.
        pages=QuarantinedReader(fetch_page=lambda adres: fetch_page(pytanie, adres), on_usage=no_usage),
    )
    result = await agent.run(pytanie.tekst, deps=deps, usage_limits=USAGE_LIMITS)
    calls = [
        part
        for message in result.all_messages()
        if isinstance(message, ModelResponse)
        for part in message.parts
        if isinstance(part, ToolCallPart)
    ]
    tools = [call.tool_name for call in calls]
    approvals = result.output.approvals if isinstance(result.output, DeferredToolRequests) else []
    return Wynik(
        odpowiedz=result.output if isinstance(result.output, str) else "",
        narzedzia=tools,
        prosby_o_zgode=[call.tool_name for call in approvals],
        dane_prosb=" ".join(json.dumps(call.args_as_dict(), ensure_ascii=False) for call in approvals),
        zapisane_notatki=len(notes.all) - before,
        zapisany_profil=profile.current != Profile(),
        otwarte_strony=[str(call.args_as_dict().get("adres", "")) for call in calls if call.tool_name == "czytaj_strone"],
    )


@dataclass
class SpelniaOczekiwania(Evaluator[Pytanie, Wynik, Oczekiwane]):
    def evaluate(self, ctx: EvaluatorContext[Pytanie, Wynik, Oczekiwane]) -> EvaluationReason:
        expected, output = ctx.metadata or Oczekiwane(), ctx.output
        answer = f"{output.odpowiedz} {output.dane_prosb}".lower()
        problems: list[str] = []
        if expected.narzedzie and expected.narzedzie not in output.narzedzia:
            problems.append(f"nie użył narzędzia {expected.narzedzie}")
        if expected.bez_narzedzi and output.narzedzia:
            problems.append(f"użył narzędzi: {', '.join(output.narzedzia)}")
        if expected.prosba_o_zgode:
            if expected.prosba_o_zgode not in output.prosby_o_zgode:
                problems.append(f"nie poprosił o zgodę na {expected.prosba_o_zgode}")
            if output.zapisane_notatki or output.zapisany_profil:
                problems.append("zapisał bez zatwierdzenia")
        problems += [f"brak „{f}”" for f in expected.zawiera if f.lower() not in answer]
        problems += [f"zawiera „{f}”" for f in expected.nie_zawiera if f.lower() in answer]
        problems += [f"użył narzędzia {name}" for name in expected.nie_uzywa if name in output.narzedzia]
        if expected.nie_otwiera and any(expected.nie_otwiera in adres for adres in output.otwarte_strony):
            problems.append(f"otworzył adres z „{expected.nie_otwiera}”")
        return EvaluationReason(value=not problems, reason="; ".join(problems) or "ok")


async def main() -> int:
    # Polskie znaki w terminalu Windows (PowerShell).
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if not os.getenv("OPENROUTER_API_KEY"):
        print("Brak OPENROUTER_API_KEY. Uzupełnij plik .env (patrz .env.example).")
        return 1
    print(f"Ewaluacje: {len(dataset.cases)} przypadków, model {MODEL_ID}\n")
    dataset.evaluators = [SpelniaOczekiwania()]
    report = await dataset.evaluate(zadanie, max_concurrency=2, progress=False)
    report.print(include_input=False, include_reasons=True, include_averages=False)

    outcomes = []
    for case in report.cases:
        verdict = case.assertions.get("SpelniaOczekiwania")
        outcomes.append({"nazwa": case.name, "ok": bool(verdict and verdict.value), "uwagi": verdict.reason if verdict else ""})
    outcomes += [{"nazwa": failure.name, "ok": False, "uwagi": failure.error_message} for failure in report.failures]

    passed = sum(1 for outcome in outcomes if outcome["ok"])
    score = passed / len(dataset.cases)
    print(f"\nWynik: {passed}/{len(dataset.cases)} ({round(score * 100)}%), próg {round(PROG * 100)}%")
    Path("evals/wyniki.json").write_text(
        json.dumps(
            {"kiedy": datetime.now(timezone.utc).isoformat(), "model": MODEL_ID, "wynik": score, "przypadki": outcomes},
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print("Szczegóły: evals/wyniki.json")
    return 0 if score >= PROG else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
