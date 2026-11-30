"""DZIENNIK BEZPIECZEŃSTWA (lekcja 10): każda blokada trafia do tabeli security_log.

Zapisujemy rodzaj i krótki powód, nigdy pełnej treści rozmowy. Zapis klientem zalogowanej
osoby (user_id wypełnia baza); całość czyta tylko administrator. Odpowiednik web/lib/security-log.ts.
"""

import logging
from typing import Literal

from postgrest import AsyncPostgrestClient
from postgrest.types import ReturnMethod

log = logging.getLogger("agent")

SecurityKind = Literal["odrzucone_wejscie", "zatrzymana_odpowiedz", "limit_godzinowy", "limit_dzienny"]


async def log_security_event(db: AsyncPostgrestClient, kind: SecurityKind, reason: str) -> None:
    try:
        await db.from_("security_log").insert({"kind": kind, "reason": reason[:300]}, returning=ReturnMethod.minimal).execute()
    except Exception:
        log.exception("Nie udało się zapisać zdarzenia bezpieczeństwa")
