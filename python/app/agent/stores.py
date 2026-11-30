"""TYPY DANYCH I MAGAZYNÓW, na których pracują narzędzia agenta, misje i triage.

Narzędzia nie łączą się z bazą same: dostają magazyny (w aplikacji Supabase, w testach
i ewaluacjach pamięć). Odpowiednik typów z web/agent/tools.ts.
"""

from datetime import datetime
from typing import Protocol

from pydantic import BaseModel


class Note(BaseModel):
    id: int
    content: str
    created_at: datetime


class Profile(BaseModel):
    name: str | None = None
    preferences: dict[str, str] = {}


class KnowledgeChunk(BaseModel):
    tytul: str
    tresc: str
    podobienstwo: float


class NotesStore(Protocol):
    """Notatki użytkownika (tabela notes)."""

    async def list(self, limit: int) -> list[Note]: ...

    async def add(self, content: str) -> Note: ...


class ProfileStore(Protocol):
    """Profil użytkownika: to, co agent o nim pamięta (tabela profiles)."""

    async def load(self) -> Profile: ...

    async def remember(self, name: str | None, preferences: dict[str, str]) -> Profile: ...

    async def forget(self) -> None: ...


class KnowledgeStore(Protocol):
    """Baza wiedzy firmy (tabele kb_documents, kb_chunks)."""

    async def search(self, question: str) -> list[KnowledgeChunk]: ...
