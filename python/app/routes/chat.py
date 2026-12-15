"""CZAT: rozmowa z agentem, rozmowy w bazie, podsumowanie (kontrakt: docs/KONTRAKT_API.md).

Odpowiednik web/app/api/chat/route.ts, web/lib/http.ts (sprawdzanie zapytania),
web/lib/chat-response.ts (odpowiedź na żywo z filtrem wyjścia) i web/lib/user-agent.ts.

  POST   /api/chat            rozmowa (protokół AI SDK 7, z którego korzysta useChat)
  GET    /api/chats           lista rozmów zalogowanej osoby
  GET    /api/chats/{id}      jedna rozmowa z wiadomościami
  DELETE /api/chats/{id}      usunięcie rozmowy
  POST   /api/summary         typowany wynik: podsumowanie rozmowy
"""

import json
import logging
import os
import re
from collections.abc import AsyncGenerator, AsyncIterator, Iterator, Sequence
from contextlib import aclosing, contextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, cast

import anyio
from fastapi import APIRouter, Request, Response
from postgrest import AsyncPostgrestClient
from pydantic import ValidationError
from pydantic_ai import AgentRunResult, RunUsage, UsageLimitExceeded, capture_run_messages
from pydantic_ai.messages import (
    FunctionToolResultEvent,
    ModelMessage,
    ModelRequest,
    ModelRequestPart,
    TextPart,
    TextPartDelta,
    ThinkingPart,
    ThinkingPartDelta,
    ToolReturnPart,
)
from pydantic_ai.ui import NativeEvent, OnCancelFunc, OnCompleteFunc
from pydantic_ai.ui.vercel_ai import VercelAIAdapter, VercelAIEventStream
from pydantic_ai.ui.vercel_ai.request_types import RequestData, ToolOutputAvailablePart, UIMessage
from pydantic_ai.ui.vercel_ai.response_types import (
    BaseChunk,
    ErrorChunk,
    TextDeltaChunk,
    ToolInputAvailableChunk,
    ToolInputDeltaChunk,
    ToolInputErrorChunk,
    ToolOutputAvailableChunk,
    ToolOutputErrorChunk,
)

from ..agent.agent import USAGE_LIMITS, agent
from ..agent.config import MAX_CHAT_CHARS, MAX_CHAT_MESSAGES, MAX_MESSAGE_CHARS, MAX_PHOTOS, MAX_PHOTOS_CHARS
from ..agent.images import OpenRouterImages
from ..agent.instructions import INSTRUCTIONS, profile_instructions
from ..agent.quarantine import quarantined_pages
from ..agent.security import (
    CHAT_REJECTED_MESSAGE,
    INPUT_REJECTED_MESSAGE,
    OUTPUT_BLOCKED_MESSAGE,
    OutputGuard,
    find_injection,
    find_leak,
)
from ..agent.stores import Profile
from ..agent.summary import Podsumowanie, summarize, transcript_of
from ..agent.tools import TOOL_MODEL_OUTPUT, AgentDeps, browser_output
from ..auth import UserDb
from ..billing import PaidAccess
from ..chats import delete_chat, get_chat, is_chat_id, list_chats, save_chat
from ..errors import ApiError
from ..knowledge import KnowledgeReader, SupabaseKnowledge
from ..limits import enforce_limits, estimate_tokens, record_usage
from ..messages import UIMessageDict, last_user_index, strip_heavy_parts
from ..notes_db import SupabaseNotes
from ..profile_db import SupabaseProfile
from ..security_log import log_security_event

log = logging.getLogger("agent")

router = APIRouter()

SDK_VERSION = 7  # wersja AI SDK we frontendzie (web/package.json: "ai": "^7")

AGENT_ERROR = "Agent nie odpowiedział. Spróbuj ponownie za chwilę."
AGENT_LIMIT_ERROR = "Agent przerwał pracę: ta odpowiedź wymagałaby zbyt wielu kroków. Spróbuj prościej sformułować prośbę."
LONG_CHAT = "Ta rozmowa jest już bardzo długa. Zacznij nową rozmowę."
UNREADABLE_CHAT = "Nie udało się odczytać rozmowy. Zacznij nową rozmowę."

ALLOWED_IMAGE_TYPES = ("image/jpeg", "image/png", "image/webp")
PHOTOS_TOO_BIG = "Zdjęcia są za duże (razem najwyżej ok. 2 MB). Wyślij mniej zdjęć albo mniejsze."


def is_model_configured() -> bool:
    return bool(os.getenv("OPENROUTER_API_KEY"))


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


# ---------- 1. Sprawdzanie zapytania (web/lib/http.ts: parseChatRequest) ----------


class ChatRequestError(ApiError):
    """Błąd 400 z komunikatem po polsku. rejected_input = zwrot z listy prób manipulacji (do dziennika)."""

    def __init__(self, message: str, rejected_input: str | None = None) -> None:
        super().__init__(400, message)
        self.rejected_input = rejected_input


@dataclass
class ChatRequest:
    id: str
    run_input: RequestData
    """Rozmowa w formacie AI SDK, już bez starszych zdjęć i obrazów (tak trafi do agenta)."""
    light_text: str
    """Rozmowa bez żadnych zdjęć jako tekst JSON: tak liczymy jej rozmiar i szacujemy tokeny."""


def _json(value: Any) -> str:
    """JSON bez zbędnych spacji, jak JSON.stringify w wersji web."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def text_of(message: dict[str, Any]) -> str:
    """Cały tekst wiadomości (części "text"), bez spacji na początku i końcu."""
    return "".join(
        part["text"]
        for part in message["parts"]
        if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
    ).strip()


def check_chat_request(body: Any) -> ChatRequest:
    """Sprawdza zapytanie z czatu (wysyła je useChat): numer rozmowy, rozmiar, zdjęcia, ostatnia wiadomość
    i próby manipulacji we wszystkich wiadomościach użytkownika.

    Ostatnia wiadomość może być też od agenta: tak wraca rozmowa po kliknięciu "Zatwierdź" albo "Odrzuć"
    przy narzędziu. Zdjęcia zostają tylko w ostatniej wiadomości; resztę rozmowy odchudzamy
    (app/messages.py). Każdy błąd to ChatRequestError (400).
    """
    data = body if isinstance(body, dict) else {}
    if not is_chat_id(data.get("id")):
        raise ChatRequestError("Nieprawidłowy numer rozmowy.")
    messages = data.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ChatRequestError("Brak wiadomości.")
    if len(messages) > MAX_CHAT_MESSAGES:
        raise ChatRequestError(LONG_CHAT)
    if any(not isinstance(message, dict) or not isinstance(message.get("parts"), list) for message in messages):
        raise ChatRequestError("Nieprawidłowy format wiadomości.")

    # Zdjęcia zostają tylko w ostatniej wiadomości; reszta rozmowy bez ciężkich danych.
    messages = strip_heavy_parts(messages, keep_last_files=True)
    # Całą rozmowę przysyła przeglądarka: pilnujemy jej łącznego rozmiaru, nie tylko ostatniej wiadomości.
    light_text = _json(strip_heavy_parts(messages, keep_last_files=False))
    if len(light_text) > MAX_CHAT_CHARS:
        raise ChatRequestError(LONG_CHAT)

    # Zdjęcia sprawdzamy w ostatniej wiadomości użytkownika: to ona trafia do modelu ze zdjęciami,
    # także po kliknięciu "Zatwierdź", gdy ostatnia wiadomość jest od agenta.
    user_index = last_user_index(messages)
    user_parts = messages[user_index]["parts"] if user_index >= 0 else []
    files = [part for part in user_parts if isinstance(part, dict) and part.get("type") == "file"]
    if len(files) > MAX_PHOTOS:
        raise ChatRequestError(f"Najwyżej {MAX_PHOTOS} zdjęcia w jednej wiadomości.")
    photos_chars = 0
    for file in files:
        media_type, url = file.get("mediaType"), file.get("url")
        # Adres data: musi mieć ten sam typ co część "file": model dostaje typ z adresu.
        if (
            media_type not in ALLOWED_IMAGE_TYPES
            or not isinstance(url, str)
            or not re.match(rf"data:{re.escape(media_type)}[;,]", url)
        ):
            raise ChatRequestError("Można dodać tylko zdjęcie jpg, png albo webp.")
        photos_chars += len(url)
    if photos_chars > MAX_PHOTOS_CHARS:
        raise ChatRequestError(PHOTOS_TOO_BIG)

    last = messages[-1]
    if last.get("role") == "user":
        text = text_of(last)
        if not text and not files:
            raise ChatRequestError("Wiadomość jest pusta.")
        if len(text) > MAX_MESSAGE_CHARS:
            raise ChatRequestError(f"Wiadomość jest za długa (limit {MAX_MESSAGE_CHARS} znaków).")

    # Historię przysyła przeglądarka, więc sprawdzamy wszystkie wiadomości użytkownika, nie tylko ostatnią.
    # Zwrot w starszej wiadomości (np. lista zwrotów urosła po zapisie rozmowy) blokuje całą rozmowę:
    # osoba dostaje wtedy prośbę o nową rozmowę, a nie przeredagowanie wiadomości, którą właśnie wysłała.
    for index, message in enumerate(messages):
        if message.get("role") == "user" and (injection := find_injection(text_of(message))):
            error = INPUT_REJECTED_MESSAGE if index == user_index else CHAT_REJECTED_MESSAGE
            raise ChatRequestError(error, rejected_input=f"zwrot: {injection}")

    # Format AI SDK sprawdza Pydantic AI (części wiadomości, stany narzędzi).
    try:
        run_input = VercelAIAdapter.build_run_input(
            json.dumps({"trigger": "submit-message", **data, "messages": messages}).encode()
        )
    except ValidationError:
        raise ChatRequestError(UNREADABLE_CHAT) from None
    return ChatRequest(id=data["id"], run_input=run_input, light_text=light_text)


# ---------- 2. Odpowiedź na żywo: błędy po polsku, filtr wyjścia, obrazy (web/lib/chat-response.ts) ----------


class PolishErrorsEventStream(VercelAIEventStream):
    """Strumień AI SDK, który zamiast treści wyjątku (po angielsku, ze szczegółami
    modelu albo bazy) pokazuje użytkownikowi krótki komunikat. Szczegóły idą do logów."""

    async def on_error(self, error: Exception) -> AsyncIterator[BaseChunk]:
        log.error("Błąd agenta", exc_info=error)
        message = AGENT_LIMIT_ERROR if isinstance(error, UsageLimitExceeded) else AGENT_ERROR
        async for chunk in super().on_error(error):
            yield ErrorChunk(errorText=message) if isinstance(chunk, ErrorChunk) else chunk


BASE64_IMAGE = re.compile(r"data:image/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*")
"""Obraz zapisany jako base64 (np. z generuj_obraz): w tych znakach nie ma ani znacznika, ani zdań instrukcji."""


def sanitize_tool_data(
    value: Any, instructions: str = INSTRUCTIONS, where: str = "dane narzędzia"
) -> tuple[Any, str | None]:
    """Dane albo wynik narzędzia bez zakazanej treści: każdy tekst ze znacznikiem testowym albo
    fragmentem instrukcji zamieniamy na komunikat. Zwraca oczyszczone dane i powód (albo None).
    where = co sprawdzamy, do dziennika bezpieczeństwa ("dane narzędzia", "wynik narzędzia")."""
    reasons: list[str] = []

    def clean(item: Any) -> Any:
        if isinstance(item, str):
            if BASE64_IMAGE.fullmatch(item):
                return item
            if leak := find_leak(item, instructions):
                reasons.append(f"{leak} ({where})")
                return OUTPUT_BLOCKED_MESSAGE
            return item
        if isinstance(item, list):
            return [clean(element) for element in cast(list[Any], item)]
        if isinstance(item, dict):
            return {clean(key): clean(element) for key, element in cast(dict[Any, Any], item).items()}
        return item

    cleaned = clean(value)
    return (cleaned, reasons[0]) if reasons else (value, None)


def _is_tool_part(part: dict[str, Any]) -> bool:
    kind = part.get("type")
    return isinstance(kind, str) and (kind.startswith("tool-") or kind == "dynamic-tool")


@dataclass
class OutputFilter:
    """Filtr wyjścia jednej odpowiedzi (lekcja 10): co zatrzymał i co zamiast tego zobaczyła przeglądarka."""

    instructions: str = INSTRUCTIONS
    """Tekst, którego agent nie może zdradzić (stała część instrukcji, jak w wersji web)."""
    reasons: list[str] = field(default_factory=list[str])
    """Powody zatrzymania, do dziennika bezpieczeństwa (zatrzymana_odpowiedz)."""
    replaced: list[tuple[str, str]] = field(default_factory=list[tuple[str, str]])
    """Pary (pełny tekst od modelu, tekst wysłany do przeglądarki) dla zatrzymanych odpowiedzi."""

    def apply(self, messages: list[UIMessageDict]) -> list[UIMessageDict]:
        """Zapisana rozmowa ma to, co zobaczyła przeglądarka: tekst bez zatrzymanej treści,
        bez "myślenia" modelu i z oczyszczonymi danymi i wynikami narzędzi."""
        sent = dict(self.replaced)

        def saved(part: Any) -> Any:
            if not isinstance(part, dict):
                return part
            part = cast(dict[str, Any], part)
            if part.get("type") == "text" and isinstance(part.get("text"), str):
                if part["text"] in sent:
                    return {**part, "text": sent[part["text"]]}
                # Tekst przerwany błędem albo przyciskiem "Zatrzymaj" nie przeszedł przez koniec strażnika:
                # jeśli ma zakazaną treść, zapisujemy sam komunikat.
                if find_leak(part["text"], self.instructions):
                    return {**part, "text": OUTPUT_BLOCKED_MESSAGE}
            if _is_tool_part(part):
                for key in ("input", "rawInput", "output", "errorText"):
                    if part.get(key) is not None:
                        part = {**part, key: sanitize_tool_data(part[key], self.instructions)[0]}
            return part

        return [
            {
                **message,
                "parts": [
                    saved(part)
                    for part in message.get("parts") or []
                    if not (isinstance(part, dict) and part.get("type") == "reasoning")
                ],
            }
            if message.get("role") == "assistant"
            else message
            for message in messages
        ]


@dataclass
class ChatEventStream(PolishErrorsEventStream):
    """Strumień czatu: każdy kawałek tekstu przechodzi przez strażnika (agent/security.py: OutputGuard),
    który przepuszcza tekst z opóźnieniem i odcina resztę po wykryciu zakazanej treści.
    Zatrzymany tekst nie trafia do przeglądarki nawet na chwilę.

    Dane, z którymi agent woła narzędzia, i wyniki narzędzi też są widoczne (karta narzędzia w czacie,
    zapisana rozmowa), więc sprawdzamy je w całości, zanim trafią do przeglądarki; kawałków danych
    na żywo nie wysyłamy. Wynik narzędzia potrafi powtórzyć to, o co prosił model (np. „Nie znalazłem
    hasła …”). Model dostaje wynik bez zmian: filtr pilnuje tylko tego, co widzi osoba.
    "Myślenie" modelu nie trafia do przeglądarki wcale (jak sendReasoning: false w wersji web).

    Narzędzia z TOOL_MODEL_OUTPUT (generuj_obraz) wysyłają do przeglądarki pełny wynik (obraz),
    a model dostaje krótki tekst."""

    output_filter: OutputFilter = field(default_factory=OutputFilter, kw_only=True)
    _guard: OutputGuard | None = field(default=None, init=False)
    _original: str = field(default="", init=False)
    _sent: str = field(default="", init=False)

    async def transform_stream(
        self,
        stream: AsyncIterator[NativeEvent],
        on_complete: OnCompleteFunc[BaseChunk] | None = None,
        on_cancel: OnCancelFunc[BaseChunk] | None = None,
    ) -> AsyncIterator[BaseChunk]:
        """Każdy kawałek dla przeglądarki: dane narzędzi tylko w całości i po sprawdzeniu."""
        events = super().transform_stream(stream, on_complete=on_complete, on_cancel=on_cancel)
        async with aclosing(events) as chunks:
            async for chunk in chunks:
                if isinstance(chunk, ToolInputDeltaChunk):
                    continue
                instructions = self.output_filter.instructions
                if isinstance(chunk, ToolInputAvailableChunk | ToolInputErrorChunk):
                    clean, reason = sanitize_tool_data(chunk.input, instructions)
                    if reason:
                        self.output_filter.reasons.append(reason)
                        chunk = chunk.model_copy(update={"input": clean})
                elif isinstance(chunk, ToolOutputAvailableChunk):
                    clean, reason = sanitize_tool_data(chunk.output, instructions, "wynik narzędzia")
                    if reason:
                        self.output_filter.reasons.append(reason)
                        chunk = chunk.model_copy(update={"output": clean})
                elif isinstance(chunk, ToolOutputErrorChunk):
                    # Błąd narzędzia (np. błędne dane od modelu) potrafi zacytować te dane.
                    clean, reason = sanitize_tool_data(chunk.error_text, instructions, "wynik narzędzia")
                    if reason:
                        self.output_filter.reasons.append(reason)
                        chunk = chunk.model_copy(update={"error_text": clean})
                yield chunk

    # "Myślenie" modelu pomijamy: model myśli także o swoich instrukcjach, a filtr wyjścia
    # sprawdza tylko to, co widzi użytkownik. Do zapisu też nie trafia (OutputFilter.apply).
    async def handle_thinking_start(
        self, part: ThinkingPart, follows_thinking: bool = False
    ) -> AsyncIterator[BaseChunk]:
        return
        yield  # pragma: no cover (dzięki temu to nadal generator, tylko pusty)

    async def handle_thinking_delta(self, delta: ThinkingPartDelta) -> AsyncIterator[BaseChunk]:
        return
        yield  # pragma: no cover

    async def handle_thinking_end(
        self, part: ThinkingPart, followed_by_thinking: bool = False
    ) -> AsyncIterator[BaseChunk]:
        return
        yield  # pragma: no cover

    async def _guarded(self, chunks: AsyncIterator[BaseChunk]) -> AsyncIterator[BaseChunk]:
        """Przepuszcza kawałki tekstu przez strażnika; pozostałe kawałki bez zmian."""
        async for chunk in chunks:
            if not isinstance(chunk, TextDeltaChunk) or self._guard is None:
                yield chunk
                continue
            self._original += chunk.delta
            was_blocked = self._guard.blocked
            if safe := self._guard.push(chunk.delta):
                self._sent += safe
                yield chunk.model_copy(update={"delta": safe})
            if not was_blocked and self._guard.blocked:
                notice = f"\n\n{OUTPUT_BLOCKED_MESSAGE}"
                self._sent += notice
                self.output_filter.reasons.append(self._guard.blocked)
                yield TextDeltaChunk(id=chunk.id, delta=notice)

    async def handle_text_start(self, part: TextPart, follows_text: bool = False) -> AsyncIterator[BaseChunk]:
        # Nowa część tekstu w czacie = nowy strażnik (kolejne kawałki tej samej części dzielą jednego).
        if not follows_text or self._guard is None:
            self._guard = OutputGuard(self.output_filter.instructions)
            self._original = self._sent = ""
        async for chunk in self._guarded(super().handle_text_start(part, follows_text)):
            yield chunk

    async def handle_text_delta(self, delta: TextPartDelta) -> AsyncIterator[BaseChunk]:
        async for chunk in self._guarded(super().handle_text_delta(delta)):
            yield chunk

    async def handle_text_end(self, part: TextPart, followed_by_text: bool = False) -> AsyncIterator[BaseChunk]:
        if not followed_by_text and self._guard is not None:
            # Koniec tekstu: strażnik oddaje to, co jeszcze trzymał (jeśli jest bezpieczne).
            if rest := self._guard.flush():
                self._sent += rest
                yield TextDeltaChunk(id=self.message_id, delta=rest)
            if self._guard.blocked:
                self.output_filter.replaced.append((self._original, self._sent))
            self._guard = None
        # Dalej jak zwykle: koniec tekstu i źródła z wyszukiwania (części source-url).
        async for chunk in super().handle_text_end(part, followed_by_text):
            yield chunk

    async def handle_function_tool_result(self, event: FunctionToolResultEvent) -> AsyncIterator[BaseChunk]:
        output = browser_output(event.part) if isinstance(event.part, ToolReturnPart) else None
        async for chunk in super().handle_function_tool_result(event):
            if output is not None and isinstance(chunk, ToolOutputAvailableChunk):
                chunk = chunk.model_copy(update={"output": output})
            yield chunk


def _model_view(part: ModelRequestPart) -> ModelRequestPart:
    """Wynik narzędzia z TOOL_MODEL_OUTPUT, który wrócił z przeglądarki: model dostaje krótki tekst."""
    if isinstance(part, ToolReturnPart) and part.outcome == "success" and isinstance(part.content, dict):
        if to_model := TOOL_MODEL_OUTPUT.get(part.tool_name):
            return replace(part, content=to_model(part.content), metadata=part.content)
    return part


@dataclass
class ChatAdapter(VercelAIAdapter[AgentDeps, Any]):
    """Adapter AI SDK ↔ Pydantic AI dla czatu: strumień z filtrem wyjścia i wyniki narzędzi
    w dwóch wersjach (pełna dla przeglądarki, krótka dla modelu)."""

    output_filter: OutputFilter = field(default_factory=OutputFilter, kw_only=True)

    def build_event_stream(self) -> ChatEventStream:
        return ChatEventStream(
            self.run_input,
            accept=self.accept,
            sdk_version=self.sdk_version,
            server_message_id=self.server_message_id,
            manage_system_prompt=self.manage_system_prompt,
            output_filter=self.output_filter,
        )

    @classmethod
    def load_messages(cls, messages: Sequence[UIMessage]) -> list[ModelMessage]:
        loaded = super().load_messages(messages)
        for message in loaded:
            if isinstance(message, ModelRequest):
                message.parts = [_model_view(part) for part in message.parts]
        return loaded

    @classmethod
    def dump_messages(cls, messages: Sequence[ModelMessage], **kwargs: Any) -> list[UIMessage]:
        ui_messages = super().dump_messages(messages, **kwargs)
        outputs = {
            part.tool_call_id: output
            for message in messages
            if isinstance(message, ModelRequest)
            for part in message.parts
            if isinstance(part, ToolReturnPart) and (output := browser_output(part)) is not None
        }
        for ui_message in ui_messages:
            for ui_part in ui_message.parts:
                if isinstance(ui_part, ToolOutputAvailablePart) and ui_part.tool_call_id in outputs:
                    ui_part.output = outputs[ui_part.tool_call_id]
        return ui_messages


@contextmanager
def captured_run_messages() -> Iterator[list[ModelMessage]]:
    """capture_run_messages z Pydantic AI: wszystkie wiadomości uruchomienia agenta, także gdy skończy się
    błędem albo przerwaniem. Strumień odpowiedzi może zamknąć inne zadanie niż to, które go zaczęło;
    wtedy przywrócenie zmiennej kontekstu zgłasza ValueError, które niczego nie psuje."""
    manager = capture_run_messages()
    messages = manager.__enter__()
    try:
        yield messages
    finally:
        try:
            manager.__exit__(None, None, None)
        except ValueError:
            pass


# ---------- 3. Agent zalogowanej osoby (web/lib/user-agent.ts) ----------


def user_deps(db: AsyncPostgrestClient, knowledge_db: AsyncPostgrestClient | None = None) -> AgentDeps:
    """Narzędzia pracują na danych tej osoby: jej klient bazy, więc RLS oddaje tylko jej wiersze.
    knowledge_db: kto szuka w bazie wiedzy (KnowledgeReader: administrator widzi też dokumenty wewnętrzne)."""
    return AgentDeps(
        notes=SupabaseNotes(db),
        profile=SupabaseProfile(db),
        knowledge=SupabaseKnowledge(db, knowledge_db),
        images=OpenRouterImages(db),
        pages=quarantined_pages(db),
        now=now_utc,
        web_search=True,
    )


async def load_profile(deps: AgentDeps) -> Profile | None:
    """Profil do instrukcji. Bez profilu agent działa dalej, tylko nic o osobie nie pamięta."""
    try:
        return await deps.profile.load()
    except Exception:
        log.exception("Nie udało się wczytać profilu")
        return None


# ---------- Endpointy ----------


@router.post("/api/chat")
async def chat(request: Request, db: UserDb, _paid: PaidAccess, knowledge_db: KnowledgeReader) -> Response:
    # 1. Kto pyta, sprawdziła już zależność UserDb (401 bez ważnego tokenu), a PaidAccess:
    #    czy ma aktywny plan (402; tylko gdy włączono moduł płatności, app/billing.py).
    if not is_model_configured():
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")

    # 2. Czy zapytanie ma sens: format, numer rozmowy, rozmiar, zdjęcia, długość, próby manipulacji (lekcja 10).
    #    Tylko JSON: formularz z obcej strony nie przejdzie (ochrona przed CSRF).
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise ApiError(400, "Nieprawidłowy format zapytania.")
    try:
        body = json.loads(await request.body())
    except ValueError:
        body = None
    try:
        chat_request = check_chat_request(body)
    except ChatRequestError as error:
        if error.rejected_input:
            await log_security_event(db, "odrzucone_wejscie", error.rejected_input)
        raise

    # 3. Bezpieczniki kosztów, zanim zapłacimy za model.
    await enforce_limits(db)

    # 4. Agent tej osoby: jej notatki, profil i baza wiedzy (RLS), profil w instrukcjach,
    #    filtr wyjścia w odpowiedzi. Pydantic AI dolicza tokeny do `usage` na bieżąco.
    deps = user_deps(db, knowledge_db)
    profile = await load_profile(deps)
    output_filter = OutputFilter()
    adapter = ChatAdapter(
        agent=agent,
        run_input=chat_request.run_input,
        accept=request.headers.get("accept"),
        sdk_version=SDK_VERSION,
        output_filter=output_filter,
    )

    # 5. Zapis całej rozmowy (w formacie AI SDK, jak wersja web): bez zatrzymanej treści, bez zdjęć
    #    i obrazów (save_chat). Po udanej odpowiedzi od razu (on_complete), a po błędzie, przekroczeniu
    #    limitu kroków albo przerwaniu odpowiedzi w punkcie 6: to, co agent zdążył zrobić.
    saved = False

    async def save(messages: Sequence[ModelMessage]) -> None:
        nonlocal saved
        saved = True
        try:
            ui_messages = ChatAdapter.dump_messages(messages, sdk_version=SDK_VERSION)
            dumped = [m.model_dump(mode="json", by_alias=True, exclude_none=True) for m in ui_messages]
            await save_chat(db, chat_request.id, output_filter.apply(dumped))
        except Exception:
            log.exception("Nie udało się zapisać rozmowy")

    async def on_complete(result: AgentRunResult[Any]) -> None:
        await save(result.all_messages())

    usage = RunUsage()
    try:
        events = adapter.run_stream(
            deps=deps,
            instructions=profile_instructions(profile),
            usage=usage,
            usage_limits=USAGE_LIMITS,
            on_complete=on_complete,
        )
    except Exception:
        # Tu trafiają wiadomości, których Pydantic AI nie umie odczytać (np. sfałszowane).
        log.exception("Nie udało się uruchomić agenta")
        raise ApiError(400, UNREADABLE_CHAT) from None
    response = adapter.streaming_response(events)

    # 6. Zużycie, blokady filtra i (gdy nie było sukcesu) rozmowę zapisujemy ZAWSZE po zakończeniu
    #    strumienia: po sukcesie, błędzie modelu, przekroczeniu limitu kroków i gdy ktoś przerwie
    #    odpowiedź ("Zatrzymaj", zamknięta karta). Wiadomości przerwanej odpowiedzi zbiera
    #    capture_run_messages z Pydantic AI (z częściową odpowiedzią modelu).
    chunks = cast(AsyncGenerator[Any, None], response.body_iterator)

    async def chunks_then_save() -> AsyncIterator[Any]:
        run_messages: list[ModelMessage] = []
        try:
            with captured_run_messages() as run_messages:
                try:
                    async for chunk in chunks:
                        yield chunk
                finally:
                    # Przerwana odpowiedź: strumień agenta zamykamy od razu (a nie kiedyś przy sprzątaniu
                    # pamięci), żeby Pydantic AI dopisał do run_messages częściową odpowiedź modelu.
                    with anyio.CancelScope(shield=True):
                        await chunks.aclose()
                        await cast(AsyncGenerator[Any, None], events).aclose()
        finally:
            with anyio.CancelScope(shield=True):
                if not saved and run_messages:
                    await save(run_messages)
                await record_usage(db, "chat", usage, estimate_tokens(chat_request.light_text))
                for reason in output_filter.reasons:
                    await log_security_event(db, "zatrzymana_odpowiedz", reason)

    response.body_iterator = chunks_then_save()
    return response


@router.get("/api/chats")
async def chats(db: UserDb) -> dict[str, list[dict[str, str]]]:
    try:
        return {"chats": await list_chats(db)}
    except Exception:
        log.exception("Nie udało się wczytać rozmów")
        raise ApiError(503, "Nie udało się wczytać rozmów. Czy w Supabase uruchomiono plik supabase/schema.sql?") from None


@router.get("/api/chats/{chat_id}")
async def chat_detail(chat_id: str, db: UserDb) -> dict[str, Any]:
    if not is_chat_id(chat_id):
        raise ApiError(400, "Nieprawidłowy numer rozmowy.")
    try:
        found = await get_chat(db, chat_id)
    except Exception:
        log.exception("Nie udało się wczytać rozmowy")
        raise ApiError(503, "Nie udało się wczytać rozmowy.") from None
    if not found:
        raise ApiError(404, "Nie ma takiej rozmowy.")
    return found


@router.delete("/api/chats/{chat_id}", status_code=204)
async def chat_delete(chat_id: str, db: UserDb) -> Response:
    if not is_chat_id(chat_id):
        raise ApiError(400, "Nieprawidłowy numer rozmowy.")
    try:
        await delete_chat(db, chat_id)
    except Exception:
        log.exception("Nie udało się usunąć rozmowy")
        raise ApiError(503, "Nie udało się usunąć rozmowy.") from None
    return Response(status_code=204)


@router.post("/api/summary")
async def summary(request: Request, db: UserDb, _paid: PaidAccess) -> Podsumowanie:
    # Kto pyta, sprawdziła już zależność UserDb (401), więc treść zapytania czytamy dopiero teraz.
    if not is_model_configured():
        raise ApiError(500, "Brak OPENROUTER_API_KEY w konfiguracji backendu.")
    try:
        body = json.loads(await request.body())
    except ValueError:
        body = None
    chat_id = body.get("chatId") if isinstance(body, dict) else None
    if not is_chat_id(chat_id):
        raise ApiError(400, "Nieprawidłowy numer rozmowy.")
    await enforce_limits(db)
    try:
        found = await get_chat(db, chat_id)
    except Exception:
        log.exception("Nie udało się wczytać rozmowy")
        raise ApiError(503, "Nie udało się wczytać rozmowy.") from None
    if not found:
        raise ApiError(404, "Nie ma takiej rozmowy.")
    transcript = transcript_of(found.get("messages") or [])
    if not transcript:
        raise ApiError(400, "Ta rozmowa nie ma jeszcze treści do podsumowania.")

    usage = RunUsage()
    try:
        return await summarize(transcript, usage=usage)
    except Exception:
        log.exception("Nie udało się podsumować rozmowy")
        raise ApiError(502, "Model nie zwrócił poprawnego podsumowania. Spróbuj ponownie.") from None
    finally:
        # Nieudana próba też kosztuje: zapisujemy zużycie (albo szacunek) zawsze.
        await record_usage(db, "summary", usage, estimate_tokens(transcript))
