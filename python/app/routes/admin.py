"""PANELE ADMINISTRATORA (lekcje 10-11): GET /api/admin/security, GET /api/admin/dashboard.

Kontrakt: docs/KONTRAKT_API.md. Odpowiednik w wersji web: web/app/api/admin/security i web/app/api/admin/dashboard.

Bramki w parametrach sprawdzają się po kolei: najpierw administrator (401/403),
potem klucz secret do bazy (500, AdminDb). Liczby liczy baza, układa je app/admin_stats.py.
"""

import logging
from typing import Any

from fastapi import APIRouter

from .. import admin_stats
from ..admin_db import AdminDb
from ..auth import Admin
from ..errors import ApiError

log = logging.getLogger("agent")

router = APIRouter()


@router.get("/api/admin/security")
async def security(_admin: Admin, db: AdminDb) -> dict[str, Any]:
    """Zdarzenia bezpieczeństwa, alerty i osoby z największym zużyciem dziś (lekcja 10)."""
    try:
        return await admin_stats.security_overview(db)
    except Exception:
        log.exception("Nie udało się wczytać panelu bezpieczeństwa")
        raise ApiError(
            503, "Nie udało się wczytać panelu bezpieczeństwa. Czy w Supabase uruchomiono plik supabase/schema.sql?"
        ) from None


@router.get("/api/admin/dashboard")
async def dashboard(_admin: Admin, db: AdminDb, days: str | None = None) -> dict[str, Any]:
    """Użytkownicy, rozmowy, tokeny i koszty dzień po dniu (lekcja 11). ?days=30, inaczej 7 dni."""
    period = 30 if days == "30" else 7
    try:
        return await admin_stats.dashboard(db, period)
    except Exception:
        log.exception("Nie udało się wczytać panelu")
        raise ApiError(503, "Nie udało się wczytać panelu. Czy w Supabase uruchomiono plik supabase/schema.sql?") from None
