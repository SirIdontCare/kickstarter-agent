"""BEZPIECZNIKI KOSZTÓW (jak w lekcji 10), te same co w wersji web (web/lib/limits.ts).

Przed każdym wywołaniem modelu sprawdzamy dwa limity na osobę:
  - liczba wywołań modelu (odpowiedzi, misje, podsumowania) w ostatniej godzinie (RATE_LIMIT_PER_HOUR),
  - liczba tokenów od północy czasu polskiego (DAILY_TOKEN_LIMIT).
Liczniki są w bazie (tabela usage_log i funkcja usage_status), nie w pamięci serwera.
Sama decyzja (evaluate_limits) jest czystą funkcją: da się ją przetestować bez bazy.
"""

import logging
import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

import anyio
from postgrest import AsyncPostgrestClient
from postgrest.types import ReturnMethod
from pydantic_ai import RunUsage

from .agent.config import DAILY_TOKEN_LIMIT, MODEL_ID, RATE_LIMIT_PER_HOUR, TIME_ZONE
from .errors import ApiError
from .security_log import log_security_event

log = logging.getLogger("agent")

HOUR = timedelta(hours=1)

UsageKind = Literal["chat", "summary", "mission", "triage", "briefing", "webhook", "embedding", "image"]
LimitKind = Literal["limit_godzinowy", "limit_dzienny"]


@dataclass
class UsageSnapshot:
    messages_last_hour: int
    tokens_today: int
    oldest_in_hour: datetime | None  # od najstarszego wywołania z ostatniej godziny liczymy, kiedy limit puści


@dataclass
class LimitVerdict:
    kind: LimitKind
    message: str


def evaluate_limits(
    usage: UsageSnapshot,
    now: datetime,
    per_hour: int = RATE_LIMIT_PER_HOUR,
    per_day: int = DAILY_TOKEN_LIMIT,
) -> LimitVerdict | None:
    """Przekroczony limit (rodzaj i komunikat) albo None, gdy można wywołać model."""
    if usage.messages_last_hour >= per_hour:
        free_at = (usage.oldest_in_hour or now) + HOUR
        minutes = max(1, math.ceil((free_at - now).total_seconds() / 60))
        return LimitVerdict(
            "limit_godzinowy", f"Osiągnięto limit {per_hour} wiadomości na godzinę. Spróbuj ponownie za {minutes} min."
        )
    if usage.tokens_today >= per_day:
        return LimitVerdict("limit_dzienny", f"Dzienny limit {per_day} tokenów się wyczerpał. Odnowi się o północy.")
    return None


def start_of_day(now: datetime, time_zone: str = TIME_ZONE) -> datetime:
    """Północ w strefie time_zone (domyślnie Polska) dla dnia, w którym jest `now`."""
    local = now.astimezone(ZoneInfo(time_zone))
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


async def read_usage(db: AsyncPostgrestClient, now: datetime) -> UsageSnapshot:
    result = await db.rpc(
        "usage_status",
        {"hour_start": (now - HOUR).isoformat(), "day_start": start_of_day(now).isoformat()},
    ).execute()
    row = result.data[0] if isinstance(result.data, list) else result.data
    oldest = row.get("oldest_in_hour")
    return UsageSnapshot(
        messages_last_hour=int(row["messages_last_hour"]),
        tokens_today=int(row["tokens_today"]),
        oldest_in_hour=datetime.fromisoformat(oldest) if oldest else None,
    )


async def check_limits(db: AsyncPostgrestClient, now: datetime) -> LimitVerdict | None:
    return evaluate_limits(await read_usage(db, now), now)


async def enforce_limits(db: AsyncPostgrestClient) -> None:
    """Bramka przed wywołaniem modelu: 429 (z wpisem w dzienniku) albo 503, gdy nie da się sprawdzić."""
    try:
        verdict = await check_limits(db, datetime.now(timezone.utc))
    except Exception:
        log.exception("Nie udało się sprawdzić limitów")
        raise ApiError(
            503, "Nie udało się sprawdzić limitów użycia. Czy w Supabase uruchomiono plik supabase/schema.sql?"
        ) from None
    if verdict:
        await log_security_event(db, verdict.kind, verdict.message)
        raise ApiError(429, verdict.message)


async def log_usage(
    db: AsyncPostgrestClient,
    *,
    kind: UsageKind,
    model: str,
    input_tokens: int,
    output_tokens: int,
) -> None:
    await db.from_("usage_log").insert(
        {
            "kind": kind,
            "model": model,
            "input_tokens": max(0, int(input_tokens)),
            "output_tokens": max(0, int(output_tokens)),
        },
        returning=ReturnMethod.minimal,
    ).execute()


def estimate_tokens(text: str) -> int:
    """Szacunek tokenów (ok. 4 znaki na token), gdy model nie zdążył podać prawdziwej liczby."""
    return math.ceil(len(text) / 4)


async def record_usage(
    db: AsyncPostgrestClient,
    kind: UsageKind,
    usage: RunUsage,
    fallback_input_tokens: int = 0,
    model: str = MODEL_ID,
) -> None:
    """Zapis zużycia, który przetrwa przerwanie odpowiedzi (np. zamknięcie karty).
    Gdy model nie zdążył podać liczby tokenów, zapisujemy szacunek: limity mają działać zawsze."""
    with anyio.CancelScope(shield=True):
        try:
            await log_usage(
                db,
                kind=kind,
                model=model,
                input_tokens=usage.input_tokens or fallback_input_tokens,
                output_tokens=usage.output_tokens,
            )
        except Exception:
            log.exception("Nie udało się zapisać zużycia")
