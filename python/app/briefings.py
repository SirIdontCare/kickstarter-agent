"""BRIEFINGI W BAZIE (tabela agent_briefings, lekcja 9). Odpowiednik web/lib/briefings.ts i web/lib/morning.ts.

Cron i webhook nie mają zalogowanej osoby, więc zapisujemy klientem z kluczem secret
(AdminDb z admin_db.py). Dubli pilnuje sama baza (unikalne indeksy): jeden briefing
z crona dziennie i jedno zdarzenie na event_id, nawet gdy dwa wywołania przyjdą w tej samej chwili.
"""

import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, TypedDict

from postgrest import APIError, AsyncPostgrestClient
from postgrest.types import ReturnMethod

from pydantic_ai import RunUsage

from .agent.briefing import AutomationModelError, BriefingDraft, Trigger, WebhookEvent, create_morning_briefing, polish_time
from .agent.config import MODEL_ID, TIME_ZONE
from .agent.sources import dzisiaj

log = logging.getLogger("agent")

UNIQUE_VIOLATION = "23505"
"""Kod błędu bazy (Postgres): taki wiersz już jest, unikalny indeks go odrzucił."""


@dataclass
class SavedBriefing:
    created: bool  # False, gdy baza odrzuciła dubel
    id: int | None = None


async def has_cron_briefing(db: AsyncPostgrestClient, run_date: str) -> bool:
    """Czy dziś (data w Polsce) jest już briefing z crona? Sprawdzamy przed wywołaniem modelu."""
    result = await (
        db.from_("agent_briefings").select("id").eq("run_date", run_date).eq("trigger", "cron").limit(1).execute()
    )
    return len(result.data) > 0


async def event_seen(db: AsyncPostgrestClient, event_id: str) -> bool:
    """Czy to zdarzenie (event_id) już obsłużyliśmy?"""
    result = await db.from_("agent_briefings").select("id").eq("event_id", event_id).limit(1).execute()
    return len(result.data) > 0


async def log_automation_usage(db: AsyncPostgrestClient, kind: str, usage: RunUsage) -> None:
    """Zużycie automatyzacji (cron, webhook) w usage_log, bez użytkownika. Wywołuje je też kod, gdy model
    nie odpowiedział (AutomationModelError): zapis nie może zależeć od sukcesu. Błąd zapisu trafia tylko do logów."""
    if not (usage.input_tokens or usage.output_tokens):
        return
    try:
        await (
            db.from_("usage_log")
            .insert(
                {
                    "user_id": None,
                    "kind": kind,
                    "model": MODEL_ID,
                    "input_tokens": usage.input_tokens,
                    "output_tokens": usage.output_tokens,
                },
                returning=ReturnMethod.minimal,
            )
            .execute()
        )
    except Exception:
        log.exception("Nie udało się zapisać zużycia automatyzacji")


async def save_briefing(
    db: AsyncPostgrestClient,
    draft: BriefingDraft,
    event: WebhookEvent | None = None,
) -> SavedBriefing:
    """Zapis briefingu. created=False, gdy baza odrzuciła dubel (ten sam dzień z crona albo to samo event_id)."""
    duplicate = False
    try:
        result = await (
            db.from_("agent_briefings")
            .insert(
                {
                    "run_date": draft.run_date,
                    "trigger": draft.trigger,
                    "status": draft.status,
                    "content": draft.content,
                    "sources": draft.sources,
                    "event_id": event["event_id"] if event else None,
                    "event_type": event["type"] if event else None,
                }
            )
            .select("id")
            .execute()
        )
    except APIError as error:
        if error.code != UNIQUE_VIOLATION:
            raise
        duplicate = True

    # Koszt automatyzacji trafia do rejestru zużycia (bez użytkownika), także gdy baza
    # odrzuciła dubel: model już odpowiedział, więc tokeny są zużyte.
    await log_automation_usage(db, "webhook" if draft.trigger == "webhook" else "briefing", draft.usage)

    if duplicate:
        return SavedBriefing(created=False)
    return SavedBriefing(created=True, id=result.data[0]["id"])


async def list_briefings(db: AsyncPostgrestClient) -> list[dict[str, Any]]:
    """Najwyżej 50 ostatnich briefingów i reakcji na zdarzenia, od najnowszych (pola jak w kontrakcie API)."""
    result = await (
        db.from_("agent_briefings")
        .select("id, created_at, trigger, status, content, sources, event_id, event_type")
        .order("created_at", desc=True)
        .limit(50)
        .execute()
    )
    return [
        {
            "id": row["id"],
            "createdAt": row["created_at"],
            "trigger": row["trigger"],
            "status": row["status"],
            "content": row["content"],
            "sources": row["sources"],
            "eventId": row["event_id"],
            "eventType": row["event_type"],
        }
        for row in result.data
    ]


# ---------- Uruchomienie porannego briefingu (cron albo ręcznie z panelu) ----------


class MorningResult(TypedDict):
    trigger: Trigger
    status: str
    godzina: str
    created: bool
    message: str


async def run_morning_briefing(
    db: AsyncPostgrestClient,
    trigger: Trigger,
    now: datetime | None = None,
) -> MorningResult:
    """Poranny briefing od początku do końca: dane → model → zapis. Wynik do logów i odpowiedzi."""
    now = now or datetime.now(timezone.utc)
    godzina = polish_time(now)
    # Harmonogram bywa wywołany dwa razy: drugi raz tego samego dnia nie płacimy za model.
    if trigger == "cron" and await has_cron_briefing(db, dzisiaj(TIME_ZONE, now)):
        return {
            "trigger": trigger,
            "status": "ok",
            "godzina": godzina,
            "created": False,
            "message": "Briefing z crona na dziś już jest.",
        }
    try:
        draft = await create_morning_briefing(trigger, now)
    except AutomationModelError as error:
        await log_automation_usage(db, "briefing", error.usage)
        raise
    saved = await save_briefing(db, draft)
    return {
        "trigger": trigger,
        "status": draft.status,
        "godzina": godzina,
        "created": saved.created,
        "message": "Briefing zapisany." if saved.created else "Briefing z crona na dziś już jest.",
    }
