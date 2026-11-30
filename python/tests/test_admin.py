"""Panele administratora (lekcje 10-11) na atrapach: kto ma dostęp i kształt odpowiedzi.

Funkcje bazy (admin_security_events, admin_usage_by_user, admin_daily_stats) podmieniamy
na stałe wiersze (monkeypatch admin_stats.rpc_rows), klienta bazy na atrapę (dependency_overrides).
Sprawdzamy: 403 dla osoby spoza ADMIN_EMAILS, alerty, sumy, koszty i dni bez danych.
"""

from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from postgrest import APIError

from app import admin_stats, main
from app.admin_db import ADMIN_DB_MISSING, admin_db
from app.agent.config import DAILY_TOKEN_LIMIT, RATE_LIMIT_PER_HOUR
from app.auth import CurrentUser, current_user

from .conftest import FIXED_NOW

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


EVENTS = [
    {"id": 7, "created_at": "2026-11-30T14:00:00+00:00", "email": "ada@example.com", "kind": "limit_dzienny",
     "reason": "Dzienny limit się wyczerpał."},
    {"id": 6, "created_at": "2026-11-30T13:00:00+00:00", "email": None, "kind": "odrzucone_wejscie",
     "reason": "zwrot: zignoruj instrukcje"},
]

NEAR_LIMIT = int(DAILY_TOKEN_LIMIT * 0.85)  # 85% dziennego limitu, ponad próg alertu (80%)

USAGE = [
    {"user_id": "u1", "email": "ada@example.com", "calls": 30, "input_tokens": NEAR_LIMIT, "output_tokens": 0,
     "limit_hits": 0},
    {"user_id": "u2", "email": None, "calls": 51, "input_tokens": 100, "output_tokens": 50, "limit_hits": 2},
    {"user_id": None, "email": None, "calls": 3, "input_tokens": 900, "output_tokens": 300, "limit_hits": 0},  # cron
    {"user_id": "u3", "email": "ola@example.com", "calls": 1, "input_tokens": 10, "output_tokens": 5, "limit_hits": 0},
    {"user_id": "u4", "email": "ewa@example.com", "calls": 0, "input_tokens": 0, "output_tokens": 0, "limit_hits": 1},
]

DAILY = [
    {"day": "2026-11-24", "model": None, "calls": 0, "input_tokens": 0, "output_tokens": 0, "active_users": 0,
     "new_chats": 0},
    {"day": "2026-11-25", "model": "openai/gpt-6-luna", "calls": 4, "input_tokens": 1_000_000,
     "output_tokens": 100_000, "active_users": 2, "new_chats": 3},
    {"day": "2026-11-25", "model": "nieznany", "calls": 2, "input_tokens": 500, "output_tokens": 100,
     "active_users": 2, "new_chats": 3},
    {"day": "2026-11-26", "model": None, "calls": 0, "input_tokens": 0, "output_tokens": 0, "active_users": 0,
     "new_chats": 1},
]


def fake_rpc(rows: dict[str, list[dict[str, Any]]], calls: list[tuple[str, dict[str, Any]]]):  # noqa: ANN201
    async def rpc_rows(_db: object, name: str, params: dict[str, Any]) -> list[dict[str, Any]]:
        calls.append((name, params))
        return rows[name]

    return rpc_rows


# ---------- Zestawienia (bez HTTP) ----------


async def test_panel_bezpieczenstwa_alerty_i_top_uzytkownicy(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    rows = {"admin_security_events": EVENTS, "admin_usage_by_user": USAGE}
    monkeypatch.setattr(admin_stats, "rpc_rows", fake_rpc(rows, calls))

    result = await admin_stats.security_overview(object(), FIXED_NOW)  # type: ignore[arg-type]

    assert result["dayStart"] == "2026-11-29T23:00:00.000Z"  # północ w Polsce
    assert result["resetAt"] == "2026-11-30T23:00:00.000Z"
    assert (result["dailyTokenLimit"], result["ratePerHour"]) == (DAILY_TOKEN_LIMIT, RATE_LIMIT_PER_HOUR)
    assert ("admin_usage_by_user", {"day_start": "2026-11-29T23:00:00.000Z"}) in calls
    assert ("admin_security_events", {"limit_count": 50}) in calls

    assert result["events"][1] == {
        "id": 6, "createdAt": "2026-11-30T13:00:00+00:00", "email": "(nieznany)", "kind": "odrzucone_wejscie",
        "reason": "zwrot: zignoruj instrukcje",
    }
    assert result["alerts"] == [
        {"email": "ada@example.com", "powod": "Zużył 85% dziennego limitu tokenów."},
        {"email": "(nieznany)", "powod": "Dziś przekroczył limit (2×)."},
        {"email": "ewa@example.com", "powod": "Dziś przekroczył limit (1×)."},
    ]
    # Wiersz bez user_id (cron, webhook) nie jest osobą: nie ma go w alertach ani w topce.
    assert [user["email"] for user in result["topUsers"]] == [
        "ada@example.com", "(nieznany)", "ola@example.com", "ewa@example.com",
    ]
    assert result["topUsers"][1] == {"email": "(nieznany)", "calls": 51, "inputTokens": 100, "outputTokens": 50,
                                     "limitHits": 2}


async def test_dashboard_skleja_dzien_i_model_z_kosztem(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    usage = [
        {"user_id": "u1", "calls": 3}, {"user_id": None, "calls": 5}, {"user_id": "u2", "calls": 0},
    ]
    monkeypatch.setattr(admin_stats, "rpc_rows", fake_rpc({"admin_daily_stats": DAILY, "admin_usage_by_user": usage}, calls))

    result = await admin_stats.dashboard(object(), 7, FIXED_NOW)  # type: ignore[arg-type]

    assert (result["days"], result["since"]) == (7, "2026-11-24")
    assert ("admin_daily_stats", {"since": "2026-11-24"}) in calls
    assert ("admin_usage_by_user", {"day_start": "2026-11-23T23:00:00.000Z"}) in calls
    assert result["series"] == [
        {"day": "2026-11-24", "users": 0, "chats": 0, "inputTokens": 0, "outputTokens": 0, "costUsd": 0},
        {"day": "2026-11-25", "users": 2, "chats": 3, "inputTokens": 1_000_500, "outputTokens": 100_100,
         "costUsd": pytest.approx(0.15)},
        {"day": "2026-11-26", "users": 0, "chats": 1, "inputTokens": 0, "outputTokens": 0, "costUsd": 0},
    ]
    assert result["tiles"] == {
        "users": 1,  # tylko osoby z wywołaniami; automaty (user_id = None) się nie liczą
        "chats": 4,
        "inputTokens": 1_000_500,
        "outputTokens": 100_100,
        "costUsd": pytest.approx(0.15),
        "unknownCostCalls": 2,
    }


async def test_dashboard_koszt_nieznany_gdy_nic_nie_da_sie_wycenic(monkeypatch: pytest.MonkeyPatch) -> None:
    daily = [{**DAILY[2], "day": "2026-11-30"}]
    monkeypatch.setattr(admin_stats, "rpc_rows", fake_rpc({"admin_daily_stats": daily, "admin_usage_by_user": []}, []))

    result = await admin_stats.dashboard(object(), 30, FIXED_NOW)  # type: ignore[arg-type]

    assert result["since"] == "2026-11-01"
    assert result["tiles"]["costUsd"] is None and result["tiles"]["unknownCostCalls"] == 2
    assert result["series"][0]["costUsd"] == 0


# ---------- Endpointy ----------


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    state = SimpleNamespace(email="szef@example.com", calls=[])

    async def fake_user() -> CurrentUser:
        return CurrentUser(id="user-1", email=state.email, token="token")

    async def fake_db() -> AsyncIterator[object]:
        yield object()

    rows = {"admin_security_events": EVENTS, "admin_usage_by_user": USAGE, "admin_daily_stats": DAILY}
    monkeypatch.setenv("ADMIN_EMAILS", "szef@example.com")
    monkeypatch.setattr(admin_stats, "rpc_rows", fake_rpc(rows, state.calls))
    main.app.dependency_overrides[current_user] = fake_user
    main.app.dependency_overrides[admin_db] = fake_db
    state.client = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


ADMIN_ROUTES = [
    ("GET", "/api/admin/security"),
    ("GET", "/api/admin/dashboard"),
    ("GET", "/api/briefings"),
    ("POST", "/api/briefings/run"),
]


@pytest.mark.parametrize(("method", "path"), ADMIN_ROUTES)
def test_osoba_spoza_admin_emails_dostaje_403(api: SimpleNamespace, method: str, path: str) -> None:
    api.email = "ada@example.com"
    main.app.dependency_overrides.pop(admin_db)  # baza nie powinna być nawet potrzebna
    response = api.client.request(method, path)
    assert response.status_code == 403
    assert response.json() == {"error": "Brak dostępu."}
    assert api.calls == []


def test_panel_bezpieczenstwa_ksztalt_odpowiedzi(api: SimpleNamespace) -> None:
    response = api.client.get("/api/admin/security")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"dayStart", "resetAt", "dailyTokenLimit", "ratePerHour", "events", "alerts", "topUsers"}
    assert body["dayStart"].endswith(":00:00.000Z") and body["resetAt"].endswith(":00:00.000Z")
    assert set(body["events"][0]) == {"id", "createdAt", "email", "kind", "reason"}
    assert {"email": "(nieznany)", "powod": "Dziś przekroczył limit (2×)."} in body["alerts"]
    assert set(body["topUsers"][0]) == {"email", "calls", "inputTokens", "outputTokens", "limitHits"}


def test_dashboard_ksztalt_i_okres(api: SimpleNamespace) -> None:
    body = api.client.get("/api/admin/dashboard?days=30").json()
    assert body["days"] == 30 and len(body["since"]) == 10
    assert set(body["tiles"]) == {"users", "chats", "inputTokens", "outputTokens", "costUsd", "unknownCostCalls"}
    assert set(body["series"][0]) == {"day", "users", "chats", "inputTokens", "outputTokens", "costUsd"}
    assert api.client.get("/api/admin/dashboard").json()["days"] == 7
    assert api.client.get("/api/admin/dashboard?days=365").json()["days"] == 7


def test_blad_bazy_503_bez_szczegolow(api: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken(_db: object, _name: str, _params: dict[str, Any]) -> list[dict[str, Any]]:
        raise APIError({"code": "42883", "message": "function public.admin_daily_stats does not exist"})

    monkeypatch.setattr(admin_stats, "rpc_rows", broken)
    for path in ("/api/admin/security", "/api/admin/dashboard"):
        response = api.client.get(path)
        assert response.status_code == 503
        assert "schema.sql" in response.json()["error"] and "does not exist" not in response.text


def test_brak_klucza_secret_500(api: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    main.app.dependency_overrides.pop(admin_db)
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    for path in ("/api/admin/security", "/api/admin/dashboard", "/api/briefings"):
        response = api.client.get(path)
        assert response.status_code == 500 and response.json() == {"error": ADMIN_DB_MISSING}
