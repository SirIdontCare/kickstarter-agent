"""NOTATKI: magazyny, z których korzystają narzędzia agenta. Odpowiednik web/lib/notes-db.ts.

SupabaseNotes: w aplikacji. Klient bazy działa jako zalogowana osoba, więc RLS
pilnuje, że każdy widzi i zapisuje tylko swoje notatki. Kolumnę user_id wypełnia baza.
MemoryNotes: w testach i ewaluacjach, bez bazy.
"""

from datetime import datetime, timezone

from postgrest import AsyncPostgrestClient

from .agent.stores import Note


class SupabaseNotes:
    def __init__(self, db: AsyncPostgrestClient) -> None:
        self.db = db

    async def list(self, limit: int) -> list[Note]:
        result = (
            await self.db.from_("notes")
            .select("id, content, created_at")
            .order("created_at", desc=True)
            .limit(limit)
            .execute()
        )
        return [Note.model_validate(row) for row in result.data]

    async def add(self, content: str) -> Note:
        result = await self.db.from_("notes").insert({"content": content}).execute()
        return Note.model_validate(result.data[0])


class MemoryNotes:
    def __init__(self, initial: list[str] | None = None) -> None:
        self.all: list[Note] = []
        for content in initial or []:
            self._add(content)

    def _add(self, content: str) -> Note:
        note = Note(id=len(self.all) + 1, content=content, created_at=datetime.now(timezone.utc))
        self.all.insert(0, note)
        return note

    async def list(self, limit: int) -> list[Note]:
        return self.all[:limit]

    async def add(self, content: str) -> Note:
        return self._add(content)
