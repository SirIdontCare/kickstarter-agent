"""MAGAZYNY W PAMIĘCI: notatki, profil i baza wiedzy bez bazy danych.

Do testów (uv run pytest) i ewaluacji (uv run python -m evals.run): bez Supabase i bez logowania.
Odpowiednik web/lib/memory-stores.ts. Wersje z bazą: notes_db.py, profile_db.py, knowledge.py.
"""

import re

from .agent.stores import KnowledgeChunk, Profile
from .agent.tools import merge_profile
from .notes_db import MemoryNotes

__all__ = ["MemoryKnowledge", "MemoryNotes", "MemoryProfile"]


class MemoryProfile:
    def __init__(self, initial: Profile | None = None) -> None:
        self.current = initial or Profile()

    async def load(self) -> Profile:
        return self.current

    async def remember(self, name: str | None, preferences: dict[str, str]) -> Profile:
        self.current = merge_profile(self.current, name, preferences)
        return self.current

    async def forget(self) -> None:
        self.current = Profile()


def _words(text: str) -> list[str]:
    return [word for word in re.split(r"[\W_]+", text.lower()) if word]


class MemoryKnowledge:
    """Dopasowanie po wspólnych słowach (dłuższych niż 3 znaki): wystarczy do testów i ewaluacji."""

    def __init__(self, documents: list[tuple[str, str]] | None = None) -> None:
        self.documents = documents or []

    async def search(self, question: str) -> list[KnowledgeChunk]:
        wanted = {word for word in _words(question) if len(word) > 3}
        chunks = []
        for title, content in self.documents:
            hits = sum(1 for word in _words(content) if word in wanted)
            if hits:
                chunks.append(KnowledgeChunk(tytul=title, tresc=content, podobienstwo=min(1.0, 0.5 + hits / 10)))
        return sorted(chunks, key=lambda chunk: chunk.podobienstwo, reverse=True)[:3]
