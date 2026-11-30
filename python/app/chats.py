"""ROZMOWY W SUPABASE (tabela chats). Odpowiednik web/lib/chats.ts.

Jedna rozmowa = jeden wiersz, a w polu messages cała rozmowa w formacie
wiadomości AI SDK (UIMessage[]), tak samo jak w wersji web.
Zapisujemy ją w całości po każdej odpowiedzi agenta, bez zdjęć i wygenerowanych
obrazów (zamiast nich „[zdjęcie]” i obraz: None, app/messages.py).
"""

import re
from datetime import datetime, timezone
from typing import Any

from postgrest import AsyncPostgrestClient
from postgrest.types import ReturnMethod

from .messages import strip_heavy_parts

TITLE_LENGTH = 60
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


def is_chat_id(value: object) -> bool:
    return isinstance(value, str) and bool(_UUID.match(value))


def title_from(messages: list[dict[str, Any]]) -> str:
    """Tytuł rozmowy: początek pierwszej wiadomości użytkownika."""
    first = next((m for m in messages if m.get("role") == "user"), None)
    parts = (first or {}).get("parts") or []
    text = " ".join(p.get("text", "") for p in parts if isinstance(p, dict) and p.get("type") == "text")
    text = " ".join(text.split())
    if not text:
        return "Nowa rozmowa"
    return text if len(text) <= TITLE_LENGTH else text[: TITLE_LENGTH - 1] + "…"


async def list_chats(db: AsyncPostgrestClient) -> list[dict[str, str]]:
    result = await db.from_("chats").select("id, title, updated_at").order("updated_at", desc=True).limit(50).execute()
    return [{"id": row["id"], "title": row["title"], "updatedAt": row["updated_at"]} for row in result.data]


async def get_chat(db: AsyncPostgrestClient, chat_id: str) -> dict[str, Any] | None:
    result = await db.from_("chats").select("id, title, messages").eq("id", chat_id).limit(1).execute()
    return result.data[0] if result.data else None


async def save_chat(db: AsyncPostgrestClient, chat_id: str, messages: list[dict[str, Any]]) -> None:
    """Tworzy wiersz przy pierwszej wiadomości, potem go nadpisuje. Zdjęć i obrazów nie zapisujemy."""
    light = strip_heavy_parts(messages, keep_last_files=False)
    await db.from_("chats").upsert(
        {
            "id": chat_id,
            "title": title_from(light),
            "messages": light,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        },
        returning=ReturnMethod.minimal,
    ).execute()


async def delete_chat(db: AsyncPostgrestClient, chat_id: str) -> None:
    await db.from_("chats").delete().eq("id", chat_id).execute()
