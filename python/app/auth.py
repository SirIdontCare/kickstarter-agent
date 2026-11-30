"""KTO PYTA i jego klient bazy.

Frontend (Next.js, web/proxy.ts) przekazuje token zalogowanej osoby w nagłówku
Authorization: Bearer <token>. Tutaj go SPRAWDZAMY (podpis i ważność, przez Supabase),
a potem łączymy się z bazą jako ta osoba: reguły RLS oddają tylko jej wiersze.
Kluczem secret ten backend się nie posługuje.
"""

import os
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Header
from postgrest import AsyncPostgrestClient
from supabase_auth import AsyncGoTrueClient

from .admin import is_admin_email
from .errors import ApiError

SUPABASE_URL = (os.getenv("SUPABASE_URL") or "").rstrip("/")
SUPABASE_PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY") or ""


def is_supabase_configured() -> bool:
    return bool(SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY)


@dataclass
class CurrentUser:
    id: str
    email: str
    token: str


_auth_client: AsyncGoTrueClient | None = None


def _auth() -> AsyncGoTrueClient:
    """Klient logowania Supabase, jeden na cały serwer (pamięta klucze do sprawdzania podpisów)."""
    global _auth_client
    if _auth_client is None:
        _auth_client = AsyncGoTrueClient(
            url=f"{SUPABASE_URL}/auth/v1",
            headers={"apikey": SUPABASE_PUBLISHABLE_KEY},
            auto_refresh_token=False,
            persist_session=False,
        )
    return _auth_client


async def current_user(authorization: Annotated[str | None, Header()] = None) -> CurrentUser:
    """Zalogowana osoba z nagłówka Authorization albo błąd 401.

    get_claims() sprawdza podpis i ważność tokenu. Identyfikator użytkownika bierzemy
    wyłącznie stąd: nigdy z treści zapytania, adresu ani od modelu.
    """
    if not is_supabase_configured():
        raise ApiError(500, "Brak SUPABASE_URL albo SUPABASE_PUBLISHABLE_KEY w konfiguracji backendu.")
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ApiError(401, "Brak dostępu. Zaloguj się.")
    token = authorization[7:].strip()
    try:
        response = await _auth().get_claims(jwt=token)
    except Exception:
        raise ApiError(401, "Sesja wygasła albo jest nieprawidłowa. Zaloguj się ponownie.") from None
    claims = response.claims if response else None
    if not claims or not claims.get("sub"):
        raise ApiError(401, "Brak dostępu. Zaloguj się.")
    return CurrentUser(id=str(claims["sub"]), email=str(claims.get("email") or ""), token=token)


async def user_db(user: Annotated[CurrentUser, Depends(current_user)]) -> AsyncIterator[AsyncPostgrestClient]:
    """Klient bazy działający jako zalogowana osoba (jej token), więc pilnuje go RLS.

    To ten sam klient, którego używa biblioteka supabase (client.table(...)),
    tylko bez części do logowania i realtime.
    """
    async with AsyncPostgrestClient(
        f"{SUPABASE_URL}/rest/v1",
        headers={"apikey": SUPABASE_PUBLISHABLE_KEY, "Authorization": f"Bearer {user.token}"},
    ) as db:
        yield db


# Gotowe "zależności" do endpointów. scope="request": połączenie z bazą żyje do końca
# odpowiedzi, także strumieniowanej (zapis rozmowy dzieje się po ostatnim kawałku).
User = Annotated[CurrentUser, Depends(current_user)]
UserDb = Annotated[AsyncPostgrestClient, Depends(user_db, scope="request")]


async def current_admin(user: Annotated[CurrentUser, Depends(current_user)]) -> CurrentUser:
    """Administrator (e-mail w ADMIN_EMAILS) albo 403."""
    if not is_admin_email(user.email):
        raise ApiError(403, "Brak dostępu.")
    return user


Admin = Annotated[CurrentUser, Depends(current_admin)]
