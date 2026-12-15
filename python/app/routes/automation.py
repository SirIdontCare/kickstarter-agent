"""AUTOMATYZACJE (lekcja 9): GET /api/cron/morning, POST /api/webhook, GET /api/briefings, POST /api/briefings/run.

Kontrakt: docs/KONTRAKT_API.md. Odpowiednik w wersji web: web/app/api/cron/morning, web/app/api/webhook
i web/app/api/briefings (route.ts oraz run/route.ts).

Każdy endpoint zaczyna się od bramek w parametrach (zależności FastAPI). FastAPI sprawdza je
PO KOLEI, od lewej, więc ich kolejność to kolejność sprawdzeń:
  sekret automatu albo administrator (401/403) → poprawne dane (400) → klucz do modelu (500)
  → klucz secret do bazy (500, AdminDb) → dopiero potem praca.
"""

import logging
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request

from .. import briefings
from ..admin_db import AdminDb
from ..agent.briefing import (
    AutomationModelError,
    Trigger,
    WebhookEvent,
    is_model_configured,
    react_to_event,
    validate_event,
)
from ..auth import Admin
from ..errors import ApiError
from ..machine import CronSecret, WebhookSecret

log = logging.getLogger("agent")

router = APIRouter()

BRIEFING_FAILED = "Nie udało się utworzyć briefingu."


def require_model() -> None:
    """Bramka: bez klucza OpenRouter nie ma czym napisać briefingu."""
    if not is_model_configured():
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")


async def webhook_event(request: Request) -> WebhookEvent:
    """Bramka: treść zapytania musi być zdarzeniem { event_id, type, data }, inaczej 400."""
    try:
        body = await request.json()
    except Exception:
        body = None  # to nie był JSON
    checked = validate_event(body)
    if "error" in checked:
        raise ApiError(400, checked["error"])
    return checked["event"]


ModelReady = Annotated[None, Depends(require_model)]
ValidEvent = Annotated[WebhookEvent, Depends(webhook_event)]


@router.get("/api/cron/morning")
async def cron_morning(_secret: CronSecret, _model: ModelReady, db: AdminDb, request: Request) -> dict[str, Any]:
    """Poranny briefing z harmonogramu (Vercel Cron) albo ręcznie (np. skryptem z sekretem).

    Dostęp: nagłówek Authorization: Bearer <CRON_SECRET>. Vercel dodaje go sam.
    """
    # Vercel Cron dodaje nagłówek x-vercel-cron-schedule; bez niego to wywołanie ręczne.
    trigger: Trigger = "cron" if request.headers.get("x-vercel-cron-schedule") else "reczny"
    try:
        result = await briefings.run_morning_briefing(db, trigger)
    except Exception:
        log.exception("Briefing się nie udał")
        raise ApiError(502, BRIEFING_FAILED) from None
    log.info(
        "Briefing: wyzwalacz %s, status %s, %s, %s",
        result["trigger"], result["status"], result["godzina"], result["message"],
    )
    return dict(result)


@router.post("/api/webhook")
async def webhook(_secret: WebhookSecret, event: ValidEvent, _model: ModelReady, db: AdminDb) -> dict[str, Any]:
    """Reakcja agenta na zdarzenie z innego systemu: { event_id, type, data }.

    Dostęp: Authorization: Bearer <WEBHOOK_SECRET>. To samo event_id drugi raz = powtórka:
    bez modelu i bez nowego wpisu (pilnuje tego też unikalny indeks w bazie).
    """
    try:
        if await briefings.event_seen(db, event["event_id"]):
            return {"status": "powtorka"}
        draft = await react_to_event(event, datetime.now(timezone.utc))
        saved = await briefings.save_briefing(db, draft, event)
    except Exception as error:
        if isinstance(error, AutomationModelError):
            await briefings.log_automation_usage(db, "webhook", error.usage)
        log.exception("Webhook się nie udał")
        raise ApiError(502, "Nie udało się obsłużyć zdarzenia.") from None
    return {"status": "ok", "id": saved.id} if saved.created else {"status": "powtorka"}


@router.get("/api/briefings")
async def list_briefings(_admin: Admin, db: AdminDb) -> dict[str, Any]:
    """Ostatnie briefingi i reakcje na zdarzenia (tylko administrator)."""
    try:
        return {"briefings": await briefings.list_briefings(db)}
    except Exception:
        log.exception("Nie udało się wczytać briefingów")
        raise ApiError(
            503, "Nie udało się wczytać briefingów. Czy w Supabase uruchomiono plik supabase/schema.sql?"
        ) from None


@router.post("/api/briefings/run")
async def run_briefing(_admin: Admin, _model: ModelReady, db: AdminDb) -> dict[str, Any]:
    """Briefing ręcznie, teraz (przycisk w panelu „Raporty”, tylko administrator)."""
    try:
        return dict(await briefings.run_morning_briefing(db, "reczny"))
    except Exception:
        log.exception("Briefing się nie udał")
        raise ApiError(502, BRIEFING_FAILED) from None
