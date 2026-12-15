"""BAZA WIEDZY (lekcja 6): GET/POST /api/knowledge, DELETE /api/knowledge/{id}.

Kontrakt: docs/KONTRAKT_API.md. Odpowiednik w wersji web: web/app/api/knowledge/route.ts
i web/app/api/knowledge/[id]/route.ts.

  GET    /api/knowledge        dokumenty i czy można je zmieniać (zalogowany: publiczne, administrator: wszystkie)
  POST   /api/knowledge        nowy dokument { title, content, publiczny? } (tylko administrator)
  DELETE /api/knowledge/{id}   usuwa dokument razem z fragmentami (tylko administrator)

Zalogowany czyta swoim klientem (RLS: tylko dokumenty publiczne), administrator kluczem secret
(KnowledgeReader: także wewnętrzne). Zapisujemy i usuwamy kluczem secret (admin_db.py),
dopiero po sprawdzeniu, że pyta administrator.
"""

import logging
import os
import re
from typing import Any

from fastapi import APIRouter, Request, Response
from pydantic_ai import RunUsage

from ..admin import is_admin_email
from ..admin_db import ADMIN_DB_MISSING, admin_client, is_admin_db_configured
from ..agent.config import EMBEDDING_MODEL_ID
from ..auth import Admin, User, UserDb
from ..errors import ApiError
from ..knowledge import (
    MAX_CONTENT,
    MAX_TITLE,
    KnowledgeError,
    KnowledgeReader,
    delete_document,
    import_document,
    list_documents,
)
from ..limits import enforce_limits, estimate_tokens, record_usage

log = logging.getLogger("agent")

router = APIRouter()


@router.get("/api/knowledge")
async def documents(user: User, reader: KnowledgeReader) -> dict[str, Any]:
    try:
        found = await list_documents(reader)
    except Exception:
        log.exception("Nie udało się wczytać bazy wiedzy")
        raise ApiError(503, "Nie udało się wczytać bazy wiedzy. Czy w Supabase uruchomiono plik supabase/schema.sql?") from None
    return {"documents": found, "canEdit": is_admin_email(user.email)}


@router.post("/api/knowledge")
async def add_document(request: Request, _admin: Admin, db: UserDb) -> dict[str, Any]:
    # 1. Kto pyta, sprawdziła już zależność Admin (401 bez logowania, 403 dla nie-administratora).
    if not os.getenv("OPENROUTER_API_KEY"):
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")
    if not is_admin_db_configured():
        raise ApiError(500, ADMIN_DB_MISSING)

    # 2. Tytuł i treść: niepuste i nie za długie.
    try:
        body = await request.json()
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else {}
    title = body["title"].strip() if isinstance(body.get("title"), str) else ""
    content = body["content"].strip() if isinstance(body.get("content"), str) else ""
    if not title or len(title) > MAX_TITLE:
        raise ApiError(400, f"Podaj tytuł (najwyżej {MAX_TITLE} znaków).")
    if not content or len(content) > MAX_CONTENT:
        raise ApiError(400, f"Wklej treść (najwyżej {MAX_CONTENT} znaków).")
    # publiczny: true (domyślnie) = widzą wszyscy zalogowani; false = tylko administrator.
    publiczny = body.get("publiczny", True)
    if not isinstance(publiczny, bool):
        raise ApiError(400, "Pole publiczny musi mieć wartość tak albo nie.")

    # 3. Embeddingi kosztują: te same limity co rozmowa.
    await enforce_limits(db)

    # 4. Podział na fragmenty, embeddingi i zapis kluczem secret. Zużycie zapisujemy zawsze
    #    (klientem zalogowanej osoby), także gdy import się nie uda: wtedy szacunek z długości treści.
    tokens = 0
    try:
        async with admin_client() as admin_db:
            document, tokens = await import_document(admin_db, title, content, publiczny)
    except KnowledgeError as error:
        raise ApiError(502, str(error)) from None
    except Exception:
        log.exception("Nie udało się dodać dokumentu")
        raise ApiError(502, "Nie udało się dodać dokumentu.") from None
    finally:
        await record_usage(db, "embedding", RunUsage(input_tokens=tokens), estimate_tokens(content), model=EMBEDDING_MODEL_ID)
    return {
        "id": document["id"],
        "title": document["title"],
        "chunkCount": document["chunkCount"],
        "publiczny": document["publiczny"],
    }


@router.delete("/api/knowledge/{document_id}", status_code=204)
async def remove_document(document_id: str, _admin: Admin) -> Response:
    if not re.fullmatch(r"[0-9]+", document_id) or int(document_id) <= 0:
        raise ApiError(400, "Nieprawidłowy numer dokumentu.")
    if not is_admin_db_configured():
        raise ApiError(500, ADMIN_DB_MISSING)
    try:
        async with admin_client() as admin_db:
            await delete_document(admin_db, int(document_id))
    except Exception:
        log.exception("Nie udało się usunąć dokumentu")
        raise ApiError(503, "Nie udało się usunąć dokumentu.") from None
    return Response(status_code=204)
