"""BAZA WIEDZY (lekcja 6, RAG): dokumenty, z których agent bierze odpowiedzi o firmie.

kb_documents: jeden dokument = jeden wiersz. kb_chunks: fragmenty z embeddingami.
Dokument publiczny (cennik, FAQ) czyta i wyszukuje każdy zalogowany: jego klientem, funkcja kb_match w bazie.
Dokument wewnętrzny (publiczny = false) widzi tylko administrator: serwer czyta go kluczem secret
po sprawdzeniu ADMIN_EMAILS (zależność KnowledgeReader poniżej).
Dodaje i usuwa tylko administrator: zapis kluczem secret (admin_db.py).
Odpowiednik web/lib/knowledge.ts.
"""

import json
import re
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends
from postgrest import AsyncPostgrestClient
from pydantic_ai import RunUsage

from .admin import is_admin_email
from .admin_db import admin_client, is_admin_db_configured
from .agent.config import EMBEDDING_MODEL_ID
from .agent.embeddings import EmbeddingError, embed_many
from .agent.stores import KnowledgeChunk
from .auth import User, UserDb
from .limits import estimate_tokens, record_usage

MAX_TITLE = 200
MAX_CONTENT = 20_000
MAX_CHUNK = 800  # dłuższy akapit dzielimy na granicy zdania
MATCH_COUNT = 3  # tyle fragmentów dostaje agent do jednego pytania


class KnowledgeError(Exception):
    """Błąd z komunikatem po polsku, który można pokazać na stronie."""


def split_into_chunks(content: str) -> list[str]:
    """Akapit (tekst oddzielony pustą linią) = fragment; akapit dłuższy niż 800 znaków dzielimy na granicy zdania."""
    paragraphs = [p.strip() for p in re.split(r"\n[ \t]*\n", content.replace("\r\n", "\n").replace("\r", "\n")) if p.strip()]
    chunks: list[str] = []
    for paragraph in paragraphs:
        if len(paragraph) <= MAX_CHUNK:
            chunks.append(paragraph)
            continue
        current = ""
        for sentence in re.split(r"(?<=[.!?…])\s+", paragraph):
            if current and len(current) + 1 + len(sentence) > MAX_CHUNK:
                chunks.append(current)
                current = ""
            current = f"{current} {sentence}" if current else sentence
            while len(current) > MAX_CHUNK:
                chunks.append(current[:MAX_CHUNK].strip())
                current = current[MAX_CHUNK:].strip()
        if current:
            chunks.append(current)
    return chunks


async def knowledge_reader(user: User, db: UserDb) -> AsyncIterator[AsyncPostgrestClient]:
    """Klient do CZYTANIA bazy wiedzy: administrator dostaje klienta z kluczem secret (widzi też dokumenty
    wewnętrzne), każdy inny swój klient (RLS: tylko publiczne). Bez klucza secret administrator też widzi
    tylko publiczne. Zużycie zawsze zapisuje klient osoby (UserDb)."""
    if is_admin_email(user.email) and is_admin_db_configured():
        async with admin_client() as admin:
            yield admin
    else:
        yield db


KnowledgeReader = Annotated[AsyncPostgrestClient, Depends(knowledge_reader, scope="request")]


def _document(row: dict[str, object]) -> dict[str, object]:
    return {
        "id": row["id"],
        "title": row["title"],
        "chunkCount": row["chunk_count"],
        "publiczny": row.get("publiczny") is not False,
        "createdAt": row["created_at"],
    }


async def list_documents(db: AsyncPostgrestClient) -> list[dict[str, object]]:
    result = (
        await db.from_("kb_documents")
        .select("id, title, chunk_count, publiczny, created_at")
        .order("created_at", desc=True)
        .limit(200)
        .execute()
    )
    return [_document(row) for row in result.data]


async def import_document(
    admin: AsyncPostgrestClient, title: str, content: str, publiczny: bool = True
) -> tuple[dict[str, object], int]:
    """Import dokumentu (tylko administrator, klient z kluczem secret): podział, embeddingi, zapis.
    Zwraca dokument i liczbę tokenów zużytych na embeddingi. Gdy coś się nie uda, usuwa
    niedokończony dokument i zgłasza KnowledgeError z komunikatem po polsku."""
    pieces = split_into_chunks(content)
    if not pieces:
        raise KnowledgeError("Treść dokumentu jest pusta.")
    try:
        vectors, tokens = await embed_many(pieces)
    except EmbeddingError:
        raise KnowledgeError(
            "Nie udało się utworzyć embeddingów, więc dokument nie został zapisany. "
            "Sprawdź OPENROUTER_EMBEDDING_MODEL i spróbuj ponownie."
        ) from None
    try:
        created = (
            await admin.from_("kb_documents")
            .insert({"title": title, "chunk_count": len(pieces), "publiczny": publiczny})
            .execute()
        )
    except Exception:
        raise KnowledgeError("Nie udało się zapisać dokumentu. Czy w Supabase uruchomiono plik supabase/schema.sql?") from None
    row = created.data[0]
    try:
        await admin.from_("kb_chunks").insert(
            [
                # pgvector przyjmuje wektor jako tekst "[0.1,0.2,...]"
                {"document_id": row["id"], "chunk_index": i, "content": piece, "embedding": json.dumps(vectors[i])}
                for i, piece in enumerate(pieces)
            ]
        ).execute()
    except Exception:
        await admin.from_("kb_documents").delete().eq("id", row["id"]).execute()
        raise KnowledgeError("Nie udało się zapisać fragmentów. Model embeddingów musi zwracać 1536 liczb.") from None
    return _document(row), tokens


async def delete_document(admin: AsyncPostgrestClient, document_id: int) -> None:
    await admin.from_("kb_documents").delete().eq("id", document_id).execute()


class SupabaseKnowledge:
    """Wyszukiwanie po znaczeniu: embedding pytania → kb_match → najbliższe fragmenty.
    Embedding pytania to też wywołanie modelu: zapisujemy jego zużycie (rodzaj "embedding") klientem osoby (db),
    także po błędzie. search_db: kto szuka (domyślnie ta sama osoba, czyli tylko dokumenty publiczne;
    administrator w czacie: KnowledgeReader)."""

    def __init__(self, db: AsyncPostgrestClient, search_db: AsyncPostgrestClient | None = None) -> None:
        self.db = db
        self.search_db = search_db or db

    async def search(self, question: str) -> list[KnowledgeChunk]:
        tokens = 0
        try:
            vectors, tokens = await embed_many([question])
        finally:
            await record_usage(
                self.db, "embedding", RunUsage(input_tokens=tokens), estimate_tokens(question), model=EMBEDDING_MODEL_ID
            )
        vector = vectors[0]
        result = await self.search_db.rpc(
            "kb_match", {"query_embedding": json.dumps(vector), "match_count": MATCH_COUNT}
        ).execute()
        return [
            KnowledgeChunk(tytul=row["title"], tresc=row["content"], podobienstwo=round(float(row["similarity"]), 2))
            for row in (result.data or [])
        ]
