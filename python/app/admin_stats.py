"""ZESTAWIENIA DLA ADMINISTRATORA (lekcje 10-11). Odpowiednik web/lib/admin-stats.ts.

Liczy je baza (funkcje admin_* w supabase/schema.sql), a wywołuje serwer kluczem secret
(AdminDb z admin_db.py) po sprawdzeniu ADMIN_EMAILS. Tutaj tylko układamy wyniki
w kształt, który pokazują panele /admin (docs/KONTRAKT_API.md).
"""

import asyncio
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from postgrest import AsyncPostgrestClient

from .agent.briefing import iso_utc
from .agent.config import DAILY_ALERT_RATIO, DAILY_TOKEN_LIMIT, RATE_LIMIT_PER_HOUR, TIME_ZONE
from .agent.prices import estimate_cost_usd
from .agent.sources import dzisiaj
from .limits import start_of_day

UNKNOWN_EMAIL = "(nieznany)"


async def rpc_rows(db: AsyncPostgrestClient, name: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    """Wiersze zwrócone przez funkcję bazy (RPC). Błąd bazy przerywa zestawienie (endpoint odpowie 503)."""
    result = await db.rpc(name, params).execute()
    data = result.data
    if isinstance(data, list):
        return data
    return [data] if data else []


def next_day_start(day_start: datetime) -> datetime:
    """Następna północ w strefie TIME_ZONE (wtedy odnawia się limit dzienny), w UTC. Doba w dniu zmiany
    czasu ma 23 albo 25 godzin, więc liczymy północ dnia, w którym jest day_start + 36 godzin."""
    return start_of_day(day_start + timedelta(hours=36)).astimezone(timezone.utc)


def _round_half_up(value: float) -> int:
    """Zaokrąglenie jak w JavaScript (Math.round): 84,5 → 85. Zwykłe round() w Pythonie dałoby 84."""
    return math.floor(value + 0.5)


async def security_overview(db: AsyncPostgrestClient, now: datetime | None = None) -> dict[str, Any]:
    """Panel bezpieczeństwa: ostatnie zdarzenia, alerty i osoby z największym zużyciem od północy."""
    now = now or datetime.now(timezone.utc)
    day_start = start_of_day(now)
    reset_at = next_day_start(day_start)

    events, usage = await asyncio.gather(
        rpc_rows(db, "admin_security_events", {"limit_count": 50}),
        rpc_rows(db, "admin_usage_by_user", {"day_start": iso_utc(day_start)}),
    )

    # Wiersze bez user_id to automaty (cron, webhook): nie mają limitów osobowych.
    users = [row for row in usage if row.get("user_id")]
    alerts: list[dict[str, str]] = []
    for row in users:
        tokens = int(row["input_tokens"]) + int(row["output_tokens"])
        email = row.get("email") or UNKNOWN_EMAIL
        if int(row["limit_hits"]) > 0:
            alerts.append({"email": email, "powod": f"Dziś przekroczył limit ({int(row['limit_hits'])}×)."})
        elif tokens >= DAILY_TOKEN_LIMIT * DAILY_ALERT_RATIO:
            percent = _round_half_up(tokens / DAILY_TOKEN_LIMIT * 100)
            alerts.append({"email": email, "powod": f"Zużył {percent}% dziennego limitu tokenów."})

    return {
        "dayStart": iso_utc(day_start),
        "resetAt": iso_utc(reset_at),
        "dailyTokenLimit": DAILY_TOKEN_LIMIT,
        "ratePerHour": RATE_LIMIT_PER_HOUR,
        "events": [
            {
                "id": row["id"],
                "createdAt": row["created_at"],
                "email": row.get("email") or UNKNOWN_EMAIL,
                "kind": row["kind"],
                "reason": row["reason"],
            }
            for row in events
        ],
        "alerts": alerts,
        "topUsers": [
            {
                "email": row.get("email") or UNKNOWN_EMAIL,
                "calls": int(row["calls"]),
                "inputTokens": int(row["input_tokens"]),
                "outputTokens": int(row["output_tokens"]),
                "limitHits": int(row["limit_hits"]),
            }
            for row in users[:10]
        ],
    }


async def dashboard(db: AsyncPostgrestClient, days: Literal[7, 30], now: datetime | None = None) -> dict[str, Any]:
    """Panel zużycia: kafelki (sumy z okresu) i dane do wykresów dzień po dniu, z kosztem z cennika."""
    now = now or datetime.now(timezone.utc)
    today = dzisiaj(TIME_ZONE, now)
    # Południe UTC: odejmowanie dni nie przeskoczy daty przy zmianie czasu letniego.
    since_date = datetime.fromisoformat(f"{today}T12:00:00+00:00") - timedelta(days=days - 1)
    since = since_date.date().isoformat()

    daily, usage = await asyncio.gather(
        rpc_rows(db, "admin_daily_stats", {"since": since}),
        rpc_rows(db, "admin_usage_by_user", {"day_start": iso_utc(start_of_day(since_date))}),
    )

    # Wiersze dzień + model → jeden wiersz na dzień, z kosztem z cennika (agent/prices.py).
    by_day: dict[str, dict[str, Any]] = {}
    unknown_cost_calls = 0
    priced_calls = 0
    for row in daily:
        day = str(row["day"])[:10]
        entry = by_day.setdefault(
            day,
            {
                "day": day,
                "users": int(row["active_users"]),
                "chats": int(row["new_chats"]),
                "inputTokens": 0,
                "outputTokens": 0,
                "costUsd": None,
            },
        )
        if row.get("model"):
            input_tokens, output_tokens = int(row["input_tokens"]), int(row["output_tokens"])
            entry["inputTokens"] += input_tokens
            entry["outputTokens"] += output_tokens
            cost = estimate_cost_usd(row["model"], input_tokens, output_tokens)
            if cost is None:
                unknown_cost_calls += int(row["calls"])
            else:
                priced_calls += int(row["calls"])
                entry["costUsd"] = (entry["costUsd"] or 0) + cost

    # Na wykresie dzień bez kosztu to 0; w kafelku "nie wiadomo" (None), gdy nic nie dało się wycenić.
    series = [{**entry, "costUsd": 0 if entry["costUsd"] is None else entry["costUsd"]} for entry in by_day.values()]
    users = sum(1 for row in usage if row.get("user_id") and int(row["calls"]) > 0)

    return {
        "days": days,
        "since": since,
        "tiles": {
            "users": users,
            "chats": sum(entry["chats"] for entry in series),
            "inputTokens": sum(entry["inputTokens"] for entry in series),
            "outputTokens": sum(entry["outputTokens"] for entry in series),
            "costUsd": sum(entry["costUsd"] for entry in series) if priced_calls > 0 else None,
            "unknownCostCalls": unknown_cost_calls,
        },
        "series": series,
    }
