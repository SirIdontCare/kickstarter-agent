"""PROFIL W SUPABASE (lekcja 5): to, co agent pamięta o zalogowanej osobie.

Odpowiednik web/lib/profile-db.ts. Jeden wiersz na osobę (tabela profiles). "db" to klient
tej osoby (app/auth.py: UserDb), więc RLS pilnuje, że nikt nie odczyta ani nie zmieni cudzego
profilu. Kolumnę user_id wypełnia sama baza (auth.uid()).
Wersja w pamięci do testów i ewaluacji: app/memory_stores.py (MemoryProfile).
"""

from datetime import datetime, timezone

from postgrest import AsyncPostgrestClient
from postgrest.types import ReturnMethod

from .agent.stores import Profile
from .agent.tools import clean_profile, merge_profile


class SupabaseProfile:
    def __init__(self, db: AsyncPostgrestClient) -> None:
        self.db = db

    async def load(self) -> Profile:
        result = await self.db.from_("profiles").select("name, preferences").limit(1).execute()
        if not result.data:
            return Profile()
        row = result.data[0]
        # Profil da się zmienić także z pominięciem aplikacji (to dane tej osoby), więc przycinamy go przy odczycie.
        return clean_profile(row.get("name"), row.get("preferences"))

    async def remember(self, name: str | None, preferences: dict[str, str]) -> Profile:
        """Dopisuje fakty do profilu (nowe wartości zastępują stare o tej samej nazwie)."""
        profile = merge_profile(await self.load(), name, preferences)
        # upsert: wiersz tej osoby już jest — aktualizuj; nie ma — dodaj. user_id wypełnia baza (auth.uid()).
        await self.db.from_("profiles").upsert(
            {
                "name": profile.name,
                "preferences": profile.preferences,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            on_conflict="user_id",
            returning=ReturnMethod.minimal,
        ).execute()
        return profile

    async def forget(self) -> None:
        """Agent zapomina wszystko o tej osobie (RLS usuwa tylko jej wiersz)."""
        await self.db.from_("profiles").delete(returning=ReturnMethod.minimal).not_.is_("user_id", None).execute()
