"""KLIENT Z KLUCZEM SECRET — omija RLS, więc używamy go tylko tam, gdzie nie ma
zalogowanej osoby albo potrzebne są dane wielu osób (odpowiednik web/lib/supabase-admin.ts):
  - cron i webhook (routes/automation.py): zapis briefingów,
  - baza wiedzy: dodawanie i usuwanie dokumentów (tylko administrator),
  - panele administratora: zestawienia (tylko administrator).
Dane zalogowanej osoby (rozmowy, notatki, profil) czytamy jej klientem z auth.py (UserDb).
"""

import os
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends
from postgrest import AsyncPostgrestClient

from .auth import SUPABASE_URL
from .errors import ApiError

ADMIN_DB_MISSING = "Brakuje SUPABASE_SECRET_KEY w konfiguracji backendu (Supabase → Settings → API Keys, klucz sb_secret_)."


def is_admin_db_configured() -> bool:
    return bool(SUPABASE_URL and os.getenv("SUPABASE_SECRET_KEY"))


def admin_client() -> AsyncPostgrestClient:
    """Nowy klient z kluczem secret. Zamknij go po użyciu (async with)."""
    key = os.getenv("SUPABASE_SECRET_KEY") or ""
    if not SUPABASE_URL or not key:
        raise ApiError(500, ADMIN_DB_MISSING)
    return AsyncPostgrestClient(f"{SUPABASE_URL}/rest/v1", headers={"apikey": key, "Authorization": f"Bearer {key}"})


async def admin_db() -> AsyncIterator[AsyncPostgrestClient]:
    async with admin_client() as db:
        yield db


AdminDb = Annotated[AsyncPostgrestClient, Depends(admin_db, scope="request")]
"""Zależność endpointu: klient z kluczem secret, żyje do końca odpowiedzi."""
