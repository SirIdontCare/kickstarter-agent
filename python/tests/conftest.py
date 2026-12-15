"""Wspólne narzędzia testów: udawany model, magazyny w pamięci, stała data.

Testy sprawdzają NASZ kod (narzędzia, zatwierdzanie, typowany wynik, endpointy),
a nie mądrość modelu. Modelu i bazy nie wywołujemy: nic nie kosztuje i działa bez kluczy.
To, czy agent podejmuje dobre decyzje, sprawdzają ewaluacje: uv run python -m evals.run
Odpowiednik web/tests/helpers.ts.
"""

import json
import os
from collections.abc import AsyncIterator, Iterator
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any

os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from pydantic_ai import ModelMessage, ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart  # noqa: E402
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, DeltaToolCalls, FunctionModel  # noqa: E402

from app import limits, main  # noqa: E402
from app.agent.images import FakeImages  # noqa: E402
from app.agent.tools import AgentDeps  # noqa: E402
from app.auth import CurrentUser, current_user, user_db  # noqa: E402
from app.errors import ApiError  # noqa: E402
from app.memory_stores import MemoryKnowledge, MemoryNotes, MemoryProfile  # noqa: E402
from app.routes import chat as chat_routes  # noqa: E402

FIXED_NOW = datetime(2026, 11, 30, 15, 0, tzinfo=timezone.utc)  # poniedziałek, 16:00 w Polsce

CHAT_ID = "0b6f1c1e-4a1b-4c3d-9e8f-123456789abc"


def fixed_now() -> datetime:
    return FIXED_NOW


def memory_deps(
    notes: list[str] | None = None,
    knowledge: list[tuple[str, str]] | None = None,
) -> AgentDeps:
    """Zależności agenta w pamięci: notatki, profil, baza wiedzy, obrazy, stała data, bez wyszukiwania."""
    return AgentDeps(
        notes=MemoryNotes(notes),
        profile=MemoryProfile(),
        knowledge=MemoryKnowledge(knowledge),
        images=FakeImages(),
        now=fixed_now,
        pages=NoPages(),
    )


class NoPages:
    """Czytanie stron w testach: bez internetu (test, który go potrzebuje, podmienia deps.pages)."""

    async def read(self, adres: str, pytanie: str) -> dict[str, Any]:
        return {"blad": "Czytanie stron jest wyłączone w testach.", "pobrano": "teraz"}


def scripted_model(tool_name: str, args: dict[str, object], final_text: str) -> FunctionModel:
    """Model, który najpierw woła narzędzie `tool_name`, a po jego wyniku odpowiada `final_text`.

    Działa też w trybie strumieniowym (tak rozmawia endpoint /api/chat).
    """

    def tool_was_answered(messages: list[ModelMessage]) -> bool:
        last = messages[-1]
        return isinstance(last, ModelRequest) and any(isinstance(p, ToolReturnPart) for p in last.parts)

    def respond(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        if tool_was_answered(messages):
            return ModelResponse(parts=[TextPart(final_text)])
        return ModelResponse(parts=[ToolCallPart(tool_name, args, tool_call_id=f"call-{tool_name}")])

    async def respond_stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str | DeltaToolCalls]:
        if tool_was_answered(messages):
            yield final_text
        else:
            yield {0: DeltaToolCall(name=tool_name, json_args=json.dumps(args), tool_call_id=f"call-{tool_name}")}

    return FunctionModel(respond, stream_function=respond_stream)


def streaming_text_model(chunks: list[str]) -> FunctionModel:
    """Model strumieniowy, który odsyła podany tekst kawałkami (do testów filtra wyjścia)."""

    async def stream(_messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str]:
        for chunk in chunks:
            yield chunk

    return FunctionModel(stream_function=stream)


# ---------- Endpointy: zapytania i odpowiedzi czatu ----------


def user_message(text: str, message_id: str = "m-user") -> dict[str, Any]:
    return {"id": message_id, "role": "user", "parts": [{"type": "text", "text": text}]}


def chat_body(messages: list[dict[str, Any]]) -> dict[str, Any]:
    return {"trigger": "submit-message", "id": CHAT_ID, "messages": messages}


def stream_chunks(text: str) -> list[dict[str, Any]]:
    """Kawałki strumienia AI SDK (linie "data: {...}")."""
    chunks = []
    for line in text.splitlines():
        if line.startswith("data: ") and line != "data: [DONE]":
            chunks.append(json.loads(line[6:]))
    return chunks


def streamed_text(text: str) -> str:
    """Cały tekst, który przeglądarka złożyła z kawałków text-delta."""
    return "".join(chunk.get("delta", "") for chunk in stream_chunks(text) if chunk["type"] == "text-delta")


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    """Aplikacja bez bazy: zalogowana Ada, agent na magazynach w pamięci, zapisy do list w `state`."""
    deps = memory_deps()
    state = SimpleNamespace(
        deps=deps, notes=deps.notes, saved={}, usage=[], events=[], limit_message=None, chats={}
    )

    async def fake_user() -> CurrentUser:
        return CurrentUser(id="user-1", email="ada@example.com", token="token")

    async def fake_db() -> AsyncIterator[object]:
        yield object()

    async def fake_enforce_limits(_db: object) -> None:
        if state.limit_message:
            raise ApiError(429, state.limit_message)

    async def fake_save_chat(_db: object, chat_id: str, messages: list[dict[str, Any]]) -> None:
        state.saved[chat_id] = messages

    async def fake_get_chat(_db: object, chat_id: str) -> dict[str, Any] | None:
        return state.chats.get(chat_id)

    async def fake_log_usage(_db: object, **entry: Any) -> None:
        state.usage.append(entry)

    async def fake_log_security_event(_db: object, kind: str, reason: str) -> None:
        state.events.append((kind, reason))

    main.app.dependency_overrides[current_user] = fake_user
    main.app.dependency_overrides[user_db] = fake_db
    monkeypatch.setenv("OPENROUTER_API_KEY", "test")
    monkeypatch.setattr(chat_routes, "enforce_limits", fake_enforce_limits)
    monkeypatch.setattr(chat_routes, "save_chat", fake_save_chat)
    monkeypatch.setattr(chat_routes, "get_chat", fake_get_chat)
    monkeypatch.setattr(chat_routes, "log_security_event", fake_log_security_event)
    monkeypatch.setattr(chat_routes, "user_deps", lambda _db, _knowledge_db=None: state.deps)
    monkeypatch.setattr(limits, "log_usage", fake_log_usage)
    state.client = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()
