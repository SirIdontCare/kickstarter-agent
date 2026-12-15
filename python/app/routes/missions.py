"""MISJE I TRIAGE (lekcja 8): zadania z gotowym wynikiem do przeczytania przez człowieka.

  GET  /api/missions        lista misji z polami formularza (strona /misje buduje się z tej listy)
  POST /api/missions/run    uruchamia misję { missionId, input } i zwraca wynik
  POST /api/triage          sortuje maile { text } i przygotowuje szkice odpowiedzi

Kontrakt: docs/KONTRAKT_API.md. Odpowiedniki w wersji web: web/app/api/missions/route.ts,
web/app/api/missions/run/route.ts i web/app/api/triage/route.ts.
Niczego nie zapisujemy w bazie (poza zużyciem) i niczego nie wysyłamy.
"""

import json
import logging
import os
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Request

from ..agent.missions import MISSIONS, MissionInputError, default_mission_context, find_mission, validate_mission_input
from ..agent.triage import MAX_EMAIL_CHARS, MAX_EMAILS, split_emails, triage_emails
from ..auth import User, UserDb
from ..billing import PaidAccess
from ..errors import ApiError
from ..knowledge import SupabaseKnowledge
from ..limits import enforce_limits, estimate_tokens, record_usage

log = logging.getLogger("agent")

router = APIRouter()

MISSION_ERROR = "Misja się nie udała. Spróbuj ponownie za chwilę."


def is_model_configured() -> bool:
    return bool(os.getenv("OPENROUTER_API_KEY"))


def iso_now() -> str:
    """Teraz w UTC, w tym samym formacie co wersja web: 2026-11-30T15:00:00.000Z."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def read_json(request: Request) -> dict[str, Any]:
    """Treść zapytania jako słownik; zepsuty JSON albo coś innego niż obiekt = pusty słownik."""
    try:
        body = await request.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


@router.get("/api/missions")
async def missions(_user: User) -> dict[str, Any]:
    return {
        "missions": [
            {
                "id": mission.id,
                "nazwa": mission.nazwa,
                "opis": mission.opis,
                "pola": [field.model_dump() for field in mission.pola],
            }
            for mission in MISSIONS
        ]
    }


@router.post("/api/missions/run")
async def run_mission(request: Request, db: UserDb, _paid: PaidAccess) -> dict[str, Any]:
    # 1. Kto pyta, sprawdziła już zależność UserDb (401 bez ważnego tokenu).
    if not is_model_configured():
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")

    # 2. Która misja i czy formularz jest poprawnie wypełniony (400), zanim cokolwiek zapłacimy.
    body = await read_json(request)
    mission = find_mission(body.get("missionId"))
    if mission is None:
        raise ApiError(400, "Nie ma takiej misji.")
    try:
        values = validate_mission_input(mission, body.get("input"))
    except MissionInputError as error:
        raise ApiError(400, str(error)) from None

    # 3. Bezpieczniki kosztów.
    await enforce_limits(db)

    # 4. Misja. Licznik w kontekście zbiera zużycie każdego wywołania modelu, także nieudanego.
    ctx = default_mission_context()
    model_called = True
    try:
        done = await mission.run(values, ctx)
    except MissionInputError as error:
        model_called = False  # błąd w danych, zanim zawołaliśmy model
        raise ApiError(400, str(error)) from None
    except Exception:
        log.exception("Misja %s się nie udała", mission.id)
        raise ApiError(502, MISSION_ERROR) from None
    finally:
        # Zużycie zapisujemy zawsze, także po nieudanej misji: to, co zdążyło się zużyć,
        # a gdy model nie podał liczb, szacunek (ok. 4 znaki na token).
        if model_called:
            measured = ctx.meter.input_tokens or ctx.meter.output_tokens
            fallback = 0 if measured else estimate_tokens(json.dumps(values, ensure_ascii=False, separators=(",", ":")))
            await record_usage(db, "mission", ctx.meter, fallback)
    return {"missionId": mission.id, "wykonano": iso_now(), "wynik": done.wynik.model_dump(mode="json")}


@router.post("/api/triage")
async def triage(request: Request, db: UserDb, _paid: PaidAccess) -> dict[str, Any]:
    if not is_model_configured():
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")

    body = await read_json(request)
    text = body.get("text")
    emails = split_emails(text) if isinstance(text, str) else []
    if not emails:
        raise ApiError(400, "Wklej co najmniej jeden mail.")
    if len(emails) > MAX_EMAILS:
        raise ApiError(400, f"Najwyżej {MAX_EMAILS} maili naraz.")
    if any(len(email) > MAX_EMAIL_CHARS for email in emails):
        raise ApiError(400, f"Jeden mail może mieć najwyżej {MAX_EMAIL_CHARS} znaków.")

    await enforce_limits(db)

    # Błąd jednego maila nie przerywa całości: taki mail dostaje kartę z polem "blad".
    result = await triage_emails(emails, SupabaseKnowledge(db))
    await record_usage(db, "triage", result.usage, estimate_tokens("\n".join(emails)))
    return {
        "wykonano": iso_now(),
        "podsumowanie": result.podsumowanie,
        "maile": [card.model_dump(mode="json") for card in result.maile],
    }
