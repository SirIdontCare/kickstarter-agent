"""KONTO: GET /api/me, GET/DELETE /api/profile (lekcja 5).

Kontrakt: docs/KONTRAKT_API.md. Odpowiednik w wersji web: web/app/api/me/route.ts
i web/app/api/profile/route.ts.

  GET    /api/me        kto jest zalogowany i czy jest administratorem (nawigacja w interfejsie)
  GET    /api/profile   co agent pamięta o zalogowanej osobie
  DELETE /api/profile   agent zapomina wszystko o tej osobie
"""

import logging
from typing import Any

from fastapi import APIRouter, Response

from ..admin import is_admin_email
from ..auth import User, UserDb
from ..errors import ApiError
from ..profile_db import SupabaseProfile

log = logging.getLogger("agent")

router = APIRouter()


@router.get("/api/me")
async def me(user: User) -> dict[str, Any]:
    return {"email": user.email, "isAdmin": is_admin_email(user.email)}


@router.get("/api/profile")
async def profile(db: UserDb) -> dict[str, Any]:
    try:
        return (await SupabaseProfile(db).load()).model_dump()
    except Exception:
        log.exception("Nie udało się wczytać profilu")
        raise ApiError(503, "Nie udało się wczytać profilu.") from None


@router.delete("/api/profile", status_code=204)
async def forget_profile(db: UserDb) -> Response:
    try:
        await SupabaseProfile(db).forget()
    except Exception:
        log.exception("Nie udało się usunąć profilu")
        raise ApiError(503, "Nie udało się usunąć profilu.") from None
    return Response(status_code=204)
