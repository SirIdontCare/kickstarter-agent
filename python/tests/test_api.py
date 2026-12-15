"""Endpointy FastAPI bez bazy i bez modelu: czat, konto (/api/me, /api/profile) i baza wiedzy.

Logowanie i bazę podmieniamy na atrapy (dependency_overrides i monkeypatch, fikstura `api`
w conftest.py), model na udawany. Sprawdzamy kontrakt, z którego korzysta frontend
(docs/KONTRAKT_API.md): kody odpowiedzi, format błędów i strumień AI SDK z prośbą o zatwierdzenie.
"""

import json
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, DeltaToolCalls, FunctionModel
from pydantic_ai.models.test import TestModel

from app import auth, knowledge, limits, main
from app.admin_db import ADMIN_DB_MISSING
from app.agent.agent import agent
from app.agent.config import EMBEDDING_MODEL_ID
from app.agent.stores import Profile
from app.agent.summary import summary_agent
from app.errors import ApiError
from app.knowledge import KnowledgeError
from app.profile_db import SupabaseProfile
from app.routes import account as account_routes
from app.routes import chat as chat_routes
from app.routes import knowledge as knowledge_routes

from .conftest import CHAT_ID, chat_body, scripted_model, stream_chunks, user_message


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def test_health_bez_logowania() -> None:
    body = TestClient(main.app).get("/api/health").json()
    assert body["ok"] is True and body["backend"] == "python"


def test_bez_tokenu_401(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(auth, "SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    response = TestClient(main.app).get("/api/chats")
    assert response.status_code == 401
    assert response.json() == {"error": "Brak dostępu. Zaloguj się."}


def test_zly_numer_rozmowy_400(api: Any) -> None:
    response = api.client.post("/api/chat", json={**chat_body([user_message("hej")]), "id": "zly"})
    assert response.status_code == 400
    assert "error" in response.json()


def test_za_dluga_wiadomosc_400(api: Any) -> None:
    response = api.client.post("/api/chat", json=chat_body([user_message("a" * 4001)]))
    assert response.status_code == 400
    assert "za długa" in response.json()["error"]


def test_limit_429_przed_modelem(api: Any) -> None:
    api.limit_message = "Osiągnięto limit 50 wiadomości na godzinę. Spróbuj ponownie za 5 min."
    with agent.override(model=TestModel()):
        response = api.client.post("/api/chat", json=chat_body([user_message("hej")]))
    assert response.status_code == 429
    assert response.json() == {"error": api.limit_message}
    assert api.saved == {} and api.usage == []


def test_rozmowa_z_zatwierdzeniem_zapisu(api: Any) -> None:
    model = scripted_model("zapisz_notatke", {"tresc": "bilety na piątek"}, "Zapisane.")

    # 1. Pierwsze zapytanie: agent prosi o zgodę, nic jeszcze nie zapisuje.
    with agent.override(model=model):
        first = api.client.post("/api/chat", json=chat_body([user_message("Zapisz: bilety na piątek")]))
    assert first.status_code == 200
    assert first.headers["content-type"].startswith("text/event-stream")
    chunks = stream_chunks(first.text)
    request = next(c for c in chunks if c["type"] == "tool-approval-request")
    assert api.notes.all == []
    assert len(api.usage) == 1 and api.usage[0]["kind"] == "chat"

    saved = api.saved[CHAT_ID]
    tool_part = next(p for m in saved for p in m["parts"] if p["type"] == "tool-zapisz_notatke")
    assert tool_part["state"] == "approval-requested"
    assert tool_part["input"] == {"tresc": "bilety na piątek"}

    # 2. Użytkownik klika "Zatwierdź": frontend odsyła rozmowę z odpowiedzią na prośbę.
    tool_part["state"] = "approval-responded"
    tool_part["approval"] = {"id": request["approvalId"], "approved": True}
    with agent.override(model=model):
        second = api.client.post("/api/chat", json=chat_body(saved))
    assert second.status_code == 200
    text = "".join(c.get("delta", "") for c in stream_chunks(second.text) if c["type"] == "text-delta")
    assert text == "Zapisane."
    assert [note.content for note in api.notes.all] == ["bilety na piątek"]

    final_part = next(p for m in api.saved[CHAT_ID] for p in m["parts"] if p["type"] == "tool-zapisz_notatke")
    assert final_part["state"] == "output-available"


def test_podsumowanie(api: Any) -> None:
    api.chats[CHAT_ID] = {
        "id": CHAT_ID,
        "title": "x",
        "messages": [user_message("Zapisz bilety"), {"id": "a", "role": "assistant", "parts": [{"type": "text", "text": "Zapisane."}]}],
    }
    expected = {"temat": "Bilety", "najwazniejsze": ["zapisano bilety"], "nastepne_kroki": []}
    with summary_agent.override(model=TestModel(custom_output_args=expected)):
        response = api.client.post("/api/summary", json={"chatId": CHAT_ID})
    assert response.status_code == 200
    assert response.json() == expected
    assert api.usage[-1]["kind"] == "summary"


def test_blad_modelu_po_polsku_bez_szczegolow_i_ze_zuzyciem(api: Any) -> None:
    async def broken(_messages: Any, _info: AgentInfo) -> AsyncIterator[str]:
        raise RuntimeError("provider exploded: secret details")
        yield ""  # pragma: no cover

    with agent.override(model=FunctionModel(stream_function=broken)):
        response = api.client.post("/api/chat", json=chat_body([user_message("hej")]))
    errors = [c for c in stream_chunks(response.text) if c["type"] == "error"]
    assert errors and errors[0]["errorText"] == chat_routes.AGENT_ERROR
    assert "secret" not in response.text
    assert len(api.usage) == 1 and api.usage[0]["input_tokens"] > 0  # szacunek, bo model nie podał liczby
    # Rozmowa zapisuje się także po błędzie (jak w wersji web): po odświeżeniu pytanie nie znika.
    assert [m["role"] for m in api.saved[CHAT_ID]] == ["user"]


def test_model_wolajacy_narzedzia_mimo_ostatniego_kroku_konczy_sie_komunikatem_zuzyciem_i_zapisem(api: Any) -> None:
    # Model ignoruje tool_choice="none" z ostatniego kroku: przerywa go bezpiecznik USAGE_LIMITS.
    async def always_tool(_messages: Any, _info: AgentInfo) -> AsyncIterator[DeltaToolCalls]:
        yield {0: DeltaToolCall(name="pokaz_notatki", json_args="{}")}

    with agent.override(model=FunctionModel(stream_function=always_tool)):
        response = api.client.post("/api/chat", json=chat_body([user_message("pokaż notatki")]))
    errors = [c for c in stream_chunks(response.text) if c["type"] == "error"]
    assert errors and errors[0]["errorText"] == chat_routes.AGENT_LIMIT_ERROR
    assert len(api.usage) == 1
    saved = api.saved[CHAT_ID]
    assert saved[0]["parts"][0]["text"] == "pokaż notatki"
    assert any(p["type"] == "tool-pokaz_notatki" for m in saved for p in m["parts"])


@pytest.mark.anyio
async def test_przerwana_odpowiedz_i_tak_zapisuje_zuzycie(api: Any) -> None:
    body = json.dumps(chat_body([user_message("hej")])).encode()

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    request = Request({"type": "http", "method": "POST", "path": "/api/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
    with agent.override(model=TestModel(call_tools=[], custom_output_text="długa odpowiedź " * 50)):
        response = await chat_routes.chat(request, db=object(), _paid=None, knowledge_db=object())  # type: ignore[arg-type]
        iterator = response.body_iterator
        while "długa" not in str(await iterator.__anext__()):  # przeglądarka odebrała pierwszy tekst...
            pass
        await iterator.aclose()  # ...i zamknęła kartę ("Zatrzymaj")
    assert len(api.usage) == 1 and api.usage[0]["kind"] == "chat"
    # Zapisuje się to, co agent zdążył napisać.
    saved = api.saved[CHAT_ID]
    assert [m["role"] for m in saved] == ["user", "assistant"]
    assert saved[1]["parts"][-1]["text"].startswith("długa")


def test_za_duza_rozmowa_400(api: Any) -> None:
    fake_history = [
        {"id": f"a{i}", "role": "assistant", "parts": [{"type": "text", "text": "x" * 1100}]} for i in range(59)
    ]
    response = api.client.post("/api/chat", json=chat_body([*fake_history, user_message("hej")]))
    assert response.status_code == 400
    assert "bardzo długa" in response.json()["error"]


def test_blad_bazy_przy_odczycie_rozmowy_503_json(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken_get_chat(_db: object, _chat_id: str) -> None:
        raise RuntimeError("permission denied for table chats")

    monkeypatch.setattr(chat_routes, "get_chat", broken_get_chat)
    response = api.client.get(f"/api/chats/{CHAT_ID}")
    assert response.status_code == 503
    assert response.json() == {"error": "Nie udało się wczytać rozmowy."}


def test_nieudane_podsumowanie_zapisuje_zuzycie(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    api.chats[CHAT_ID] = {"id": CHAT_ID, "title": "x", "messages": [user_message("Zapisz bilety")]}

    async def broken_summarize(_transcript: str, usage: Any = None) -> None:
        raise RuntimeError("model returned garbage")

    monkeypatch.setattr(chat_routes, "summarize", broken_summarize)
    response = api.client.post("/api/summary", json={"chatId": CHAT_ID})
    assert response.status_code == 502
    assert len(api.usage) == 1 and api.usage[0]["kind"] == "summary" and api.usage[0]["input_tokens"] > 0


def test_podsumowanie_bez_logowania_401_nawet_przy_zlym_json(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(auth, "SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    client = TestClient(main.app)
    for response in (
        client.post("/api/summary", content=b"to nie JSON", headers={"content-type": "application/json"}),
        client.post("/api/summary", json={"chatId": CHAT_ID}),
    ):
        assert response.status_code == 401
        assert response.json() == {"error": "Brak dostępu. Zaloguj się."}


def test_podsumowanie_zly_numer_rozmowy_400(api: Any) -> None:
    for request in ({"content": b"to nie JSON"}, {"json": {}}, {"json": {"chatId": "zly"}}, {"json": ["lista"]}):
        response = api.client.post("/api/summary", **request)
        assert response.status_code == 400
        assert response.json() == {"error": "Nieprawidłowy numer rozmowy."}
    assert api.usage == []


def test_podsumowanie_nieznanej_rozmowy_404(api: Any) -> None:
    response = api.client.post("/api/summary", json={"chatId": CHAT_ID})
    assert response.status_code == 404
    assert response.json() == {"error": "Nie ma takiej rozmowy."}


# ---------- Konto: /api/me i /api/profile (lekcja 5) ----------


class FakeProfileStore:
    def __init__(self, profile: Profile | None = None, broken: bool = False) -> None:
        self.profile = profile or Profile()
        self.broken = broken
        self.forgotten = False

    async def load(self) -> Profile:
        if self.broken:
            raise RuntimeError("relation profiles does not exist")
        return self.profile

    async def forget(self) -> None:
        if self.broken:
            raise RuntimeError("permission denied")
        self.forgotten = True


def test_me_mowi_kto_i_czy_admin(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    assert api.client.get("/api/me").json() == {"email": "ada@example.com", "isAdmin": False}
    monkeypatch.setenv("ADMIN_EMAILS", "szef@example.com, ADA@example.com")
    assert api.client.get("/api/me").json() == {"email": "ada@example.com", "isAdmin": True}


def test_profil_odczyt_i_zapomnienie(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    store = FakeProfileStore(Profile(name="Ada", preferences={"miasto": "Toruń"}))
    monkeypatch.setattr(account_routes, "SupabaseProfile", lambda _db: store)
    assert api.client.get("/api/profile").json() == {"name": "Ada", "preferences": {"miasto": "Toruń"}}
    response = api.client.delete("/api/profile")
    assert response.status_code == 204 and response.content == b"" and store.forgotten


def test_profil_pusty_i_bledy_bazy(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(account_routes, "SupabaseProfile", lambda _db: FakeProfileStore())
    assert api.client.get("/api/profile").json() == {"name": None, "preferences": {}}
    monkeypatch.setattr(account_routes, "SupabaseProfile", lambda _db: FakeProfileStore(broken=True))
    response = api.client.get("/api/profile")
    assert response.status_code == 503 and response.json() == {"error": "Nie udało się wczytać profilu."}
    response = api.client.delete("/api/profile")
    assert response.status_code == 503 and response.json() == {"error": "Nie udało się usunąć profilu."}


def test_konto_i_baza_wiedzy_bez_tokenu_401(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(auth, "SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    client = TestClient(main.app)
    for method, path in [
        ("GET", "/api/me"),
        ("GET", "/api/profile"),
        ("DELETE", "/api/profile"),
        ("GET", "/api/knowledge"),
        ("POST", "/api/knowledge"),
        ("DELETE", "/api/knowledge/1"),
        ("POST", "/api/chat"),
    ]:
        response = client.request(method, path)
        assert response.status_code == 401, path
        assert response.json() == {"error": "Brak dostępu. Zaloguj się."}


class FakeQuery:
    """Atrapa zapytania postgrest: zapamiętuje wywołania, zwraca przygotowane wiersze."""

    def __init__(self, calls: list[tuple[str, Any]], rows: list[dict[str, Any]]) -> None:
        self.calls = calls
        self.rows = rows

    def __getattr__(self, name: str) -> Any:
        def record(*args: Any, **kwargs: Any) -> "FakeQuery":
            self.calls.append((name, (args, kwargs)))
            return self

        return record

    @property
    def not_(self) -> "FakeQuery":
        self.calls.append(("not_", None))
        return self

    async def execute(self) -> Any:
        return SimpleNamespace(data=self.rows)


class FakeDb:
    def __init__(self, rows: list[dict[str, Any]] | None = None) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.rows = rows or []

    def from_(self, table: str) -> FakeQuery:
        self.calls.append(("from_", table))
        return FakeQuery(self.calls, self.rows)


@pytest.mark.anyio
async def test_supabase_profile_upsert_po_user_id_i_usuwa_wlasny_wiersz() -> None:
    db = FakeDb([{"name": "Ada", "preferences": {"miasto": "Toruń"}}])
    store = SupabaseProfile(db)  # type: ignore[arg-type]
    assert await store.load() == Profile(name="Ada", preferences={"miasto": "Toruń"})
    profile = await store.remember(None, {"styl": "krótko"})
    assert profile == Profile(name="Ada", preferences={"miasto": "Toruń", "styl": "krótko"})
    upsert_args, upsert_options = next(args for name, args in db.calls if name == "upsert")
    assert upsert_args[0]["name"] == "Ada" and upsert_args[0]["preferences"] == {"miasto": "Toruń", "styl": "krótko"}
    assert upsert_options["on_conflict"] == "user_id"
    assert "user_id" not in upsert_args[0]  # user_id wypełnia baza (auth.uid()), nigdy klient

    db.calls.clear()
    await store.forget()
    assert ("from_", "profiles") in db.calls and ("not_", None) in db.calls
    assert ("is_", (("user_id", None), {})) in db.calls
    assert await SupabaseProfile(FakeDb()).load() == Profile()  # type: ignore[arg-type]


@pytest.mark.anyio
async def test_supabase_profile_przycina_profil_przy_odczycie() -> None:
    # Profil da się zmienić z pominięciem aplikacji, a trafia do instrukcji: przy odczycie ma bezpieczny rozmiar.
    many = {f"fakt{i}": "x" * 500 for i in range(30)}
    db = FakeDb([{"name": "A" * 300, "preferences": {**many, "liczba": 5}}])
    profile = await SupabaseProfile(db).load()  # type: ignore[arg-type]
    assert len(profile.preferences) == 20 and "fakt29" in profile.preferences and "liczba" not in profile.preferences
    assert profile.name == "A" * 80


# ---------- Baza wiedzy: /api/knowledge (lekcja 6) ----------


@pytest.fixture
def kb(api: Any, monkeypatch: pytest.MonkeyPatch) -> Any:
    """Baza wiedzy bez bazy: dokumenty w pamięci, klient z kluczem secret to atrapa. Ada jest administratorką."""
    api.documents = [{"id": 1, "title": "Cennik 2026", "chunkCount": 2, "createdAt": "2026-11-30T15:00:00.000Z"}]
    api.imported, api.deleted, api.import_error = [], [], None
    api.admin_db = object()
    monkeypatch.setenv("ADMIN_EMAILS", "ada@example.com")

    async def fake_list(_db: object) -> list[dict[str, Any]]:
        return api.documents

    async def fake_import(
        admin_db: object, title: str, content: str, publiczny: bool = True
    ) -> tuple[dict[str, Any], int]:
        if api.import_error:
            raise api.import_error
        api.imported.append((admin_db, title, content))
        api.publiczny = publiczny
        return {"id": 7, "title": title, "chunkCount": 3, "publiczny": publiczny, "createdAt": "2026-11-30T15:00:00.000Z"}, 42

    async def fake_delete(admin_db: object, document_id: int) -> None:
        api.deleted.append((admin_db, document_id))

    class FakeAdminClient:
        async def __aenter__(self) -> object:
            return api.admin_db

        async def __aexit__(self, *_exc: object) -> None:
            return None

    async def fake_enforce_limits(_db: object) -> None:
        if api.limit_message:
            raise ApiError(429, api.limit_message)

    monkeypatch.setattr(knowledge_routes, "list_documents", fake_list)
    monkeypatch.setattr(knowledge_routes, "import_document", fake_import)
    monkeypatch.setattr(knowledge_routes, "delete_document", fake_delete)
    monkeypatch.setattr(knowledge_routes, "admin_client", FakeAdminClient)
    monkeypatch.setattr(knowledge_routes, "is_admin_db_configured", lambda: True)
    monkeypatch.setattr(knowledge_routes, "enforce_limits", fake_enforce_limits)
    return api


def test_lista_dokumentow_dla_kazdego_zalogowanego(kb: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    assert kb.client.get("/api/knowledge").json() == {"documents": kb.documents, "canEdit": True}
    monkeypatch.setenv("ADMIN_EMAILS", "szef@example.com")
    assert kb.client.get("/api/knowledge").json() == {"documents": kb.documents, "canEdit": False}


def test_lista_dokumentow_blad_bazy_503(kb: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken(_db: object) -> None:
        raise RuntimeError("relation kb_documents does not exist")

    monkeypatch.setattr(knowledge_routes, "list_documents", broken)
    response = kb.client.get("/api/knowledge")
    assert response.status_code == 503 and "schema.sql" in response.json()["error"]


def test_dodawanie_i_usuwanie_tylko_dla_administratora(kb: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ADMIN_EMAILS", "szef@example.com")
    response = kb.client.post("/api/knowledge", json={"title": "Cennik", "content": "Pakiet Start: 990 zł."})
    assert response.status_code == 403 and response.json() == {"error": "Brak dostępu."}
    response = kb.client.delete("/api/knowledge/1")
    assert response.status_code == 403 and response.json() == {"error": "Brak dostępu."}
    assert kb.imported == [] and kb.deleted == [] and kb.usage == []


def test_dodawanie_sprawdza_tytul_i_tresc(kb: Any) -> None:
    for body in [{}, {"title": "  ", "content": "x"}, {"title": "x" * 201, "content": "x"}, {"title": 5, "content": "x"}]:
        response = kb.client.post("/api/knowledge", json=body)
        assert response.status_code == 400 and "tytuł" in response.json()["error"], body
    for body in [{"title": "Cennik"}, {"title": "Cennik", "content": "  "}, {"title": "Cennik", "content": "x" * 20_001}]:
        response = kb.client.post("/api/knowledge", json=body)
        assert response.status_code == 400 and "treść" in response.json()["error"], body
    response = kb.client.post("/api/knowledge", content="nie json", headers={"content-type": "application/json"})
    assert response.status_code == 400
    assert kb.imported == [] and kb.usage == []


def test_dodanie_dokumentu_kluczem_secret_i_zuzycie_embeddingow(kb: Any) -> None:
    response = kb.client.post("/api/knowledge", json={"title": " Cennik ", "content": " Pakiet Start: 990 zł. "})
    assert response.status_code == 200
    assert response.json() == {"id": 7, "title": "Cennik", "chunkCount": 3, "publiczny": True}
    assert kb.imported == [(kb.admin_db, "Cennik", "Pakiet Start: 990 zł.")]
    assert kb.usage == [{"kind": "embedding", "model": EMBEDDING_MODEL_ID, "input_tokens": 42, "output_tokens": 0}]


def test_dokument_wewnetrzny_i_zla_wartosc_publiczny(kb: Any) -> None:
    response = kb.client.post("/api/knowledge", json={"title": "Marże", "content": "Marża 30%.", "publiczny": False})
    assert response.json()["publiczny"] is False and kb.publiczny is False
    response = kb.client.post("/api/knowledge", json={"title": "Marże", "content": "Marża 30%.", "publiczny": "nie"})
    assert response.status_code == 400 and "publiczny" in response.json()["error"]


def test_lista_dokumentow_administrator_czyta_kluczem_secret(kb: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """Administrator widzi też dokumenty wewnętrzne (klient z kluczem secret), inni tylko publiczne (swój klient)."""
    readers: list[object] = []
    admin_reader = object()

    class FakeAdminClient:
        async def __aenter__(self) -> object:
            return admin_reader

        async def __aexit__(self, *_exc: object) -> None:
            return None

    async def fake_list(db: object) -> list[dict[str, Any]]:
        readers.append(db)
        return kb.documents

    monkeypatch.setattr(knowledge, "is_admin_db_configured", lambda: True)
    monkeypatch.setattr(knowledge, "admin_client", FakeAdminClient)
    monkeypatch.setattr(knowledge_routes, "list_documents", fake_list)
    kb.client.get("/api/knowledge")
    monkeypatch.setenv("ADMIN_EMAILS", "szef@example.com")
    kb.client.get("/api/knowledge")
    assert readers[0] is admin_reader and readers[1] is not admin_reader


def test_nieudany_import_502_z_komunikatem_i_zuzyciem(kb: Any) -> None:
    kb.import_error = KnowledgeError("Nie udało się utworzyć embeddingów, więc dokument nie został zapisany.")
    response = kb.client.post("/api/knowledge", json={"title": "Cennik", "content": "Pakiet Start: 990 zł."})
    assert response.status_code == 502
    assert response.json() == {"error": "Nie udało się utworzyć embeddingów, więc dokument nie został zapisany."}
    assert len(kb.usage) == 1 and kb.usage[0]["kind"] == "embedding" and kb.usage[0]["input_tokens"] > 0

    kb.usage.clear()
    kb.import_error = RuntimeError("duplicate key value violates unique constraint: secret details")
    response = kb.client.post("/api/knowledge", json={"title": "Cennik", "content": "Pakiet Start: 990 zł."})
    assert response.status_code == 502 and response.json() == {"error": "Nie udało się dodać dokumentu."}
    assert len(kb.usage) == 1


def test_dodawanie_sprawdza_limity_przed_embeddingami(kb: Any) -> None:
    kb.limit_message = "Dzienny limit 10000 tokenów się wyczerpał. Odnowi się o północy."
    response = kb.client.post("/api/knowledge", json={"title": "Cennik", "content": "Pakiet Start: 990 zł."})
    assert response.status_code == 429 and response.json() == {"error": kb.limit_message}
    assert kb.imported == [] and kb.usage == []


def test_dodawanie_bez_klucza_secret_500(kb: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(knowledge_routes, "is_admin_db_configured", lambda: False)
    response = kb.client.post("/api/knowledge", json={"title": "Cennik", "content": "x"})
    assert response.status_code == 500 and response.json() == {"error": ADMIN_DB_MISSING}


def test_usuwanie_dokumentu(kb: Any) -> None:
    response = kb.client.delete("/api/knowledge/5")
    assert response.status_code == 204 and kb.deleted == [(kb.admin_db, 5)]
    for bad in ["abc", "0", "-1", "1.5"]:
        response = kb.client.delete(f"/api/knowledge/{bad}")
        assert response.status_code == 400 and response.json() == {"error": "Nieprawidłowy numer dokumentu."}, bad


# ---------- Wyszukiwanie w bazie wiedzy zapisuje zużycie embeddingu ----------


@pytest.mark.anyio
@pytest.mark.parametrize("anyio_backend", ["asyncio"])
async def test_wyszukiwanie_w_bazie_wiedzy_zapisuje_zuzycie_takze_po_bledzie(
    anyio_backend: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    logged: list[dict[str, Any]] = []

    async def fake_log_usage(_db: object, **entry: Any) -> None:
        logged.append(entry)

    class FakeDb:
        def rpc(self, _name: str, _params: dict[str, Any]) -> Any:
            async def execute() -> Any:
                return SimpleNamespace(data=[{"title": "Cennik", "content": "180 zł", "similarity": 0.91}])

            return SimpleNamespace(execute=execute)

    async def fake_embed_many(texts: list[str]) -> tuple[list[list[float]], int]:
        return [[0.0] * 1536 for _ in texts], 7

    monkeypatch.setattr(limits, "log_usage", fake_log_usage)
    monkeypatch.setattr(knowledge, "embed_many", fake_embed_many)
    chunks = await knowledge.SupabaseKnowledge(FakeDb()).search("Ile kosztują warsztaty?")  # type: ignore[arg-type]
    assert [chunk.tytul for chunk in chunks] == ["Cennik"]
    assert logged == [{"kind": "embedding", "model": EMBEDDING_MODEL_ID, "input_tokens": 7, "output_tokens": 0}]

    async def broken_embed_many(_texts: list[str]) -> tuple[list[list[float]], int]:
        raise knowledge.EmbeddingError("model niedostępny")

    monkeypatch.setattr(knowledge, "embed_many", broken_embed_many)
    with pytest.raises(knowledge.EmbeddingError):
        await knowledge.SupabaseKnowledge(FakeDb()).search("Ile kosztują warsztaty?")  # type: ignore[arg-type]
    assert logged[-1]["kind"] == "embedding" and logged[-1]["input_tokens"] > 0  # szacunek


@pytest.mark.anyio
@pytest.mark.parametrize("anyio_backend", ["asyncio"])
async def test_baza_wiedzy_szuka_klient_administratora_a_zuzycie_zapisuje_osoba(
    anyio_backend: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    logged: list[object] = []
    asked: list[str] = []

    async def fake_log_usage(db: object, **_entry: Any) -> None:
        logged.append(db)

    class FakeDb:
        def __init__(self, name: str) -> None:
            self.name = name

        def rpc(self, _name: str, _params: dict[str, Any]) -> Any:
            async def execute() -> Any:
                asked.append(self.name)
                return SimpleNamespace(data=[])

            return SimpleNamespace(execute=execute)

    async def fake_embed_many(texts: list[str]) -> tuple[list[list[float]], int]:
        return [[0.0] * 1536 for _ in texts], 3

    monkeypatch.setattr(limits, "log_usage", fake_log_usage)
    monkeypatch.setattr(knowledge, "embed_many", fake_embed_many)
    person, admin = FakeDb("osoba"), FakeDb("administrator")
    await knowledge.SupabaseKnowledge(person, admin).search("Jaka marża?")  # type: ignore[arg-type]
    await knowledge.SupabaseKnowledge(person).search("Jaka marża?")  # type: ignore[arg-type]
    assert asked == ["administrator", "osoba"]  # domyślnie szuka sama osoba (tylko publiczne)
    assert logged == [person, person]  # zużycie zawsze liczy się do limitów osoby
