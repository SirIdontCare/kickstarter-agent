"""Misje z lekcji 8 (raport, porównanie) i badanie w internecie, bez sieci i bez prawdziwego modelu.

Wyszukiwanie podmieniamy na gotowe notatki i źródła, model na atrapę (FunctionModel).
Odpowiednik web/tests/missions.test.ts, plus testy endpointów /api/missions.
"""

import json
import re
from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic_ai import (
    Citation,
    ModelMessage,
    ModelRequest,
    ModelResponse,
    NativeToolCallPart,
    NativeToolReturnPart,
    RequestUsage,
    RunUsage,
    TextPart,
    ToolCallPart,
    UserPromptPart,
    WebCitationSource,
    WebSearchTool,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.openrouter import OpenRouterModel
from pydantic_ai.providers.openrouter import OpenRouterProvider

from app import auth, main
from app.agent.config import MAX_WEB_SEARCHES_PER_REPLY, MODEL_ID
from app.agent.missions import (
    MISSIONS,
    Comparison,
    MissionContext,
    MissionInputError,
    Report,
    find_mission,
    validate_mission_input,
)
from app.agent.research import ResearchError, ResearchResult, Source, sources_from_messages, structure_agent, web_researcher
from app.auth import CurrentUser, current_user, user_db
from app.errors import ApiError
from app.routes import missions as missions_routes

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


# ---------- Atrapy ----------


def research(zrodla: int = 2) -> ResearchResult:
    """Gotowy wynik wyszukiwania: notatki i `zrodla` stron example.com."""
    return ResearchResult(
        notatki="Notatki z wyszukiwania.",
        zrodla=[Source(nr=i + 1, tytul=f"Strona {i + 1}", url=f"https://example.com/{i + 1}") for i in range(zrodla)],
        usage=RunUsage(requests=1, input_tokens=100, output_tokens=20),
    )


def researcher(result: ResearchResult, calls: list[str] | None = None) -> Any:
    """Atrapa wyszukiwania: zapamiętuje zadanie i zwraca gotowy wynik."""

    async def fake(zadanie: str) -> ResearchResult:
        if calls is not None:
            calls.append(zadanie)
        return result

    return fake


def prompt_text(messages: list[ModelMessage]) -> str:
    """Cały tekst, który dostał model od użytkownika (do sprawdzania zapytania)."""
    return "\n".join(
        str(part.content)
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, UserPromptPart)
    )


def output_model(args: dict[str, Any], seen: list[str] | None = None) -> FunctionModel:
    """Model, który od razu zwraca wynik w polach `args` (10 tokenów wejścia, 5 wyjścia)."""

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if seen is not None:
            seen.append(f"{info.instructions}\n{prompt_text(messages)}")
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, args)],
            usage=RequestUsage(input_tokens=10, output_tokens=5),
        )

    return FunctionModel(respond)


def mission(mission_id: str) -> Any:
    found = find_mission(mission_id)
    assert found is not None
    return found


COMPARISON_INPUT = {"firma1": "A", "firma2": "B", "firma3": "C", "kryteria": "cena, darmowy plan"}


# ---------- Misje ----------


async def test_raport_zrodla_tylko_z_wyszukiwania_fakt_bez_prawdziwego_zrodla_wypada() -> None:
    model = output_model(
        {
            "podsumowanie": "Trzy zdania.",
            "fakty": [
                {"tekst": "Fakt ze źródłem", "zrodla": [1, 7, 1]},
                {"tekst": "Fakt z wymyślonym źródłem", "zrodla": [9]},
            ],
            "wnioski": ["Wniosek"],
            "nieustalone": ["Ceny na 2027"],
        }
    )
    ctx = MissionContext(research=researcher(research()))
    with structure_agent.override(model=model):
        done = await mission("raport").run({"temat": "Kawiarnie"}, ctx)
    report = done.wynik
    assert isinstance(report, Report)
    assert [fakt.model_dump() for fakt in report.fakty] == [{"tekst": "Fakt ze źródłem", "zrodla": [1]}]
    assert len(report.zrodla) == 2
    assert report.temat == "Kawiarnie"
    assert done.usage.input_tokens == 110  # wyszukiwanie + ułożenie w pola
    assert done.usage.output_tokens == 25


def broken_output_model() -> FunctionModel:
    """Model, który odpowiada tekstem zamiast wyniku w polach (10 tokenów wejścia, 5 wyjścia za każdym razem)."""

    def respond(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("to nie jest JSON")], usage=RequestUsage(input_tokens=10, output_tokens=5))

    return FunctionModel(respond)


async def test_nieudana_misja_zuzycie_wyszukiwania_i_ukladania_zostaje_w_liczniku() -> None:
    ctx = MissionContext(research=researcher(research()), model=broken_output_model())
    with pytest.raises(Exception):
        await mission("raport").run({"temat": "Kawiarnie"}, ctx)
    # Wyszukiwanie (100 + 20) i każda próba ułożenia w pola (10 + 5).
    assert ctx.meter.input_tokens >= 110 and ctx.meter.output_tokens >= 25


async def test_udana_misja_licznik_rowny_zuzyciu() -> None:
    ctx = MissionContext(research=researcher(research()))
    with structure_agent.override(model=output_model(REPORT_OUTPUT)):
        done = await mission("raport").run({"temat": "Kawiarnie"}, ctx)
    assert (ctx.meter.input_tokens, ctx.meter.output_tokens) == (done.usage.input_tokens, done.usage.output_tokens) == (110, 25)


async def test_raport_model_dostaje_ponumerowane_zrodla_i_instrukcje() -> None:
    seen: list[str] = []
    model = output_model({"podsumowanie": "x", "fakty": [], "wnioski": [], "nieustalone": []}, seen)
    with structure_agent.override(model=model):
        await mission("raport").run({"temat": "Kawiarnie"}, MissionContext(research=researcher(research())))
    assert "[1] Strona 1 (https://example.com/1)" in seen[0]
    assert "<notatki>\nNotatki z wyszukiwania.\n</notatki>" in seen[0]
    assert "Fakty bierzesz WYŁĄCZNIE z notatek" in seen[0]


async def test_porownanie_tabela_zawsze_kryteria_x_firmy_braki_jako_brak_danych() -> None:
    model = output_model(
        {
            "tabela": [["10 zł", "", "12 zł"], ["tak", "nie", "tak", "nadmiarowa kolumna"]],
            "rekomendacja": "Najlepszy wybór, jeśli zależy Ci na cenie: A",
            "uzasadnienie": "Najtańszy.",
        }
    )
    with structure_agent.override(model=model):
        done = await mission("porownanie").run(COMPARISON_INPUT, MissionContext(research=researcher(research())))
    data = done.wynik
    assert isinstance(data, Comparison)
    assert data.tabela == [["10 zł", "brak danych", "12 zł"], ["tak", "nie", "tak"]]
    assert data.firmy == ["A", "B", "C"] and data.kryteria == ["cena", "darmowy plan"]
    assert data.rekomendacja is not None and data.rekomendacja.startswith("Najlepszy wybór")


async def test_porownanie_przy_zbyt_wielu_brakach_nie_ma_rekomendacji() -> None:
    model = output_model({"tabela": [["brak danych", "Brak danych", "x"]], "rekomendacja": "A", "uzasadnienie": "?"})
    with structure_agent.override(model=model):
        done = await mission("porownanie").run(
            {**COMPARISON_INPUT, "kryteria": "cena, wsparcie"}, MissionContext(research=researcher(research()))
        )
    assert done.wynik.rekomendacja is None
    assert done.wynik.uzasadnienie == "W tabeli brakuje zbyt wielu danych, żeby rzetelnie coś polecić."


async def test_porownanie_bez_zrodel_nie_ma_rekomendacji() -> None:
    model = output_model({"tabela": [["1", "2", "3"], ["4", "5", "6"]], "rekomendacja": "A", "uzasadnienie": "Bo tak."})
    with structure_agent.override(model=model):
        done = await mission("porownanie").run(COMPARISON_INPUT, MissionContext(research=researcher(research(0))))
    assert done.wynik.rekomendacja is None
    assert done.wynik.uzasadnienie.startswith("W tabeli brakuje")


async def test_porownanie_zla_liczba_kryteriow_to_blad_danych_bez_wywolania_modelu() -> None:
    calls: list[str] = []
    for kryteria in ("cena", "a, b, c, d, e, f", " , cena, "):
        with pytest.raises(MissionInputError):
            await mission("porownanie").run(
                {**COMPARISON_INPUT, "kryteria": kryteria}, MissionContext(research=researcher(research(), calls))
            )
    assert calls == []


def test_walidacja_formularza_misji() -> None:
    with pytest.raises(MissionInputError):
        validate_mission_input(mission("raport"), {})
    with pytest.raises(MissionInputError):
        validate_mission_input(mission("raport"), {"temat": "x" * 201})
    with pytest.raises(MissionInputError):
        validate_mission_input(mission("raport"), None)
    with pytest.raises(MissionInputError):
        validate_mission_input(mission("raport"), {"temat": 123})
    assert validate_mission_input(mission("raport"), {"temat": "  Kawa  ", "inne": "x"}) == {"temat": "Kawa"}


def test_pola_misji_jak_w_wersji_web() -> None:
    assert [m.id for m in MISSIONS] == ["raport", "porownanie"]
    assert mission("raport").pola[0].model_dump() == {
        "nazwa": "temat",
        "etykieta": "Temat raportu",
        "typ": "text",
        "maxDlugosc": 200,
        "wymagane": True,
        "podpowiedz": "np. Rynek kawiarni specialty w Polsce w 2026",
    }
    pola = mission("porownanie").pola
    assert [p.nazwa for p in pola] == ["firma1", "firma2", "firma3", "kryteria"]
    assert [p.maxDlugosc for p in pola] == [80, 80, 80, 200]


# ---------- Badanie w internecie: źródła tylko z wyszukiwania ----------


def test_zrodla_tylko_z_wyszukiwania_bez_powtorek_i_ponumerowane() -> None:
    def cite(url: str, title: str | None = None) -> Citation:
        return Citation(sources=[WebCitationSource(url=url, title=title)])

    messages: list[ModelMessage] = [
        ModelRequest(parts=[UserPromptPart("Szukaj https://wpisane-przez-uzytkownika.pl")]),
        ModelResponse(
            parts=[
                NativeToolCallPart(tool_name="web_search", args={"query": "kawa"}),
                NativeToolReturnPart(
                    tool_name="web_search",
                    content=[{"url": "https://wynik.pl/a", "title": " Wynik A "}, {"url": "ftp://plik.pl"}],
                ),
                # Adres wpisany przez model w tekście, bez cytowania, nie jest źródłem.
                TextPart(
                    "Notatki, zob. https://zmyslone.pl",
                    citations=[cite("https://wynik.pl/a", "inny tytuł"), cite("https://strona.pl/b", "")],
                ),
            ],
            provider_name="openrouter",
            provider_details={
                "annotations": [
                    {"type": "url_citation", "url_citation": {"url": "https://or.pl/c", "title": "OR", "start_index": 0, "end_index": 1}},
                    {"type": "file", "file": {"name": "x.pdf"}},
                ]
            },
        ),
    ]
    assert [s.model_dump() for s in sources_from_messages(messages)] == [
        {"nr": 1, "tytul": "Wynik A", "url": "https://wynik.pl/a"},
        {"nr": 2, "tytul": "strona.pl", "url": "https://strona.pl/b"},  # brak tytułu: nazwa strony
        {"nr": 3, "tytul": "OR", "url": "https://or.pl/c"},
    ]


def test_zrodlo_z_zepsutym_adresem_nie_przerywa_misji() -> None:
    citations = [Citation(sources=[WebCitationSource(url="https://[zepsuty", title=None)])]
    sources = sources_from_messages([ModelResponse(parts=[TextPart("x", citations=citations)])])
    assert [(s.tytul, s.url) for s in sources] == [("https://[zepsuty", "https://[zepsuty")]


async def test_nieudane_wyszukiwanie_zuzyte_tokeny_trafiaja_do_licznika_misji() -> None:
    calls = 0

    def respond(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        nonlocal calls
        calls += 1
        if calls == 1:  # pierwszy krok się udaje i kosztuje...
            return ModelResponse(
                parts=[ToolCallPart("nie_ma_takiego_narzedzia", {}, tool_call_id="c1")],
                usage=RequestUsage(input_tokens=50, output_tokens=5),
            )
        raise RuntimeError("model niedostępny")  # ...a drugi się nie udaje

    ctx = MissionContext(research=web_researcher(FunctionModel(respond)))
    with pytest.raises(ResearchError):
        await mission("raport").run({"temat": "Kawiarnie"}, ctx)
    assert (ctx.meter.input_tokens, ctx.meter.output_tokens) == (50, 5)


def test_najwyzej_12_zrodel() -> None:
    citations = [Citation(sources=[WebCitationSource(url=f"https://s.pl/{i}", title=f"S{i}")]) for i in range(20)]
    sources = sources_from_messages([ModelResponse(parts=[TextPart("x", citations=citations)])])
    assert [s.nr for s in sources] == list(range(1, 13))


async def test_researcher_na_odpowiedzi_w_formacie_openrouter() -> None:
    """Prawdziwy OpenRouterModel, tylko zamiast internetu gotowa odpowiedź (httpx2.MockTransport).
    Sprawdza, że prosimy o wyszukiwarkę OpenRouter i że adnotacje url_citation stają się źródłami."""
    requests: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(json.loads(request.content))
        return httpx2.Response(
            200,
            json={
                "id": "gen-1",
                "object": "chat.completion",
                "created": 1764514800,
                "model": MODEL_ID,
                "provider": "OpenAI",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "native_finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": "Kawa kosztuje 15 zł ([kawa.pl](https://kawa.pl/raport)).",
                            "annotations": [
                                {
                                    "type": "url_citation",
                                    "url_citation": {
                                        "url": "https://kawa.pl/raport",
                                        "title": "Raport o kawie",
                                        "content": "Kawa kosztuje 15 zł.",
                                        "start_index": 20,
                                        "end_index": 54,
                                    },
                                }
                            ],
                        },
                    }
                ],
                "usage": {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120},
            },
        )

    async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as http_client:
        model = OpenRouterModel(MODEL_ID, provider=OpenRouterProvider(api_key="test", http_client=http_client))
        result = await web_researcher(model)("Zbierz informacje o kawie")

    tools = requests[0]["tools"]
    assert {
        "type": "openrouter:web_search",
        "parameters": {"search_context_size": "medium", "max_uses": MAX_WEB_SEARCHES_PER_REPLY, "engine": "auto", "max_results": 5},
    } in tools
    assert [s.model_dump() for s in result.zrodla] == [{"nr": 1, "tytul": "Raport o kawie", "url": "https://kawa.pl/raport"}]
    assert result.notatki.startswith("Kawa kosztuje 15 zł")
    assert result.usage.input_tokens == 100 and result.usage.output_tokens == 20


async def test_researcher_szuka_przez_openrouter_i_zbiera_zrodla() -> None:
    seen: list[AgentInfo] = []

    def search(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.append(info)
        return ModelResponse(
            parts=[
                TextPart(
                    "Kawa w 2026 kosztuje 15 zł [1].",
                    citations=[Citation(sources=[WebCitationSource(url="https://kawa.pl/raport", title="Raport o kawie")])],
                )
            ],
            usage=RequestUsage(input_tokens=100, output_tokens=20),
        )

    result = await web_researcher(FunctionModel(search))("Zbierz informacje o kawie")
    assert result.notatki == "Kawa w 2026 kosztuje 15 zł [1]."
    assert [s.model_dump() for s in result.zrodla] == [{"nr": 1, "tytul": "Raport o kawie", "url": "https://kawa.pl/raport"}]
    assert result.usage.input_tokens == 100
    # Wyszukiwarka jest włączona z tymi samymi ustawieniami co w wersji web.
    tools = seen[0].model_request_parameters.native_tools
    assert len(tools) == 1 and isinstance(tools[0], WebSearchTool)
    assert tools[0].provider_settings == {"openrouter": {"engine": "auto", "max_results": 5}}
    assert tools[0].max_uses == MAX_WEB_SEARCHES_PER_REPLY  # limit wyszukań w jednym wywołaniu modelu
    assert "Jesteś researcherem" in (seen[0].instructions or "")


async def test_researcher_bez_cytowan_nie_wymysla_zrodel() -> None:
    def search(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("Zob. https://example.com, nie znaleziono danych.")])

    result = await web_researcher(FunctionModel(search))("Zbierz informacje")
    assert result.zrodla == []


# ---------- Endpointy ----------


@pytest.fixture
def missions_api(monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    state = SimpleNamespace(
        usage=[], limit_checks=0, limit_message=None, research_calls=[], research=research(), research_error=None
    )

    async def fake_user() -> CurrentUser:
        return CurrentUser(id="user-1", email="ada@example.com", token="token")

    async def fake_db() -> AsyncIterator[object]:
        yield object()

    async def fake_enforce_limits(_db: object) -> None:
        state.limit_checks += 1
        if state.limit_message:
            raise ApiError(429, state.limit_message)

    async def fake_record_usage(_db: object, kind: str, usage: RunUsage, fallback_input_tokens: int = 0) -> None:
        state.usage.append({"kind": kind, "input_tokens": usage.input_tokens or fallback_input_tokens, "output_tokens": usage.output_tokens})

    async def fake_research(zadanie: str) -> ResearchResult:
        state.research_calls.append(zadanie)
        if state.research_error:
            raise state.research_error
        return state.research

    main.app.dependency_overrides[current_user] = fake_user
    main.app.dependency_overrides[user_db] = fake_db
    monkeypatch.setenv("OPENROUTER_API_KEY", "test")
    monkeypatch.setattr(missions_routes, "enforce_limits", fake_enforce_limits)
    monkeypatch.setattr(missions_routes, "record_usage", fake_record_usage)
    monkeypatch.setattr(missions_routes, "default_mission_context", lambda: MissionContext(research=fake_research))
    state.client = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


REPORT_OUTPUT = {
    "podsumowanie": "Trzy zdania.",
    "fakty": [{"tekst": "Fakt", "zrodla": [2]}],
    "wnioski": [],
    "nieustalone": [],
}


def test_lista_misji(missions_api: SimpleNamespace) -> None:
    response = missions_api.client.get("/api/missions")
    assert response.status_code == 200
    body = response.json()
    assert [m["id"] for m in body["missions"]] == ["raport", "porownanie"]
    assert set(body["missions"][0]) == {"id", "nazwa", "opis", "pola"}
    assert body["missions"][0]["pola"][0]["maxDlugosc"] == 200


def test_misje_bez_logowania_401(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(auth, "SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    client = TestClient(main.app)
    for response in (
        client.get("/api/missions"),
        client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "x"}}),
    ):
        assert response.status_code == 401
        assert response.json() == {"error": "Brak dostępu. Zaloguj się."}


def test_misja_udana(missions_api: SimpleNamespace) -> None:
    with structure_agent.override(model=output_model(REPORT_OUTPUT)):
        response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": " Kawa "}})
    assert response.status_code == 200
    body = response.json()
    assert body["missionId"] == "raport"
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", body["wykonano"])
    assert body["wynik"]["temat"] == "Kawa"
    assert body["wynik"]["fakty"] == [{"tekst": "Fakt", "zrodla": [2]}]
    assert body["wynik"]["zrodla"][0] == {"nr": 1, "tytul": "Strona 1", "url": "https://example.com/1"}
    assert missions_api.usage == [{"kind": "mission", "input_tokens": 110, "output_tokens": 25}]


def test_nieznana_misja_400_bez_limitow(missions_api: SimpleNamespace) -> None:
    response = missions_api.client.post("/api/missions/run", json={"missionId": "hakowanie", "input": {}})
    assert response.status_code == 400
    assert response.json() == {"error": "Nie ma takiej misji."}
    response = missions_api.client.post("/api/missions/run", content=b"to nie JSON")
    assert response.status_code == 400
    assert missions_api.limit_checks == 0


def test_zly_formularz_400_przed_limitami_i_modelem(missions_api: SimpleNamespace) -> None:
    response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "x" * 201}})
    assert response.status_code == 400
    assert response.json() == {"error": "Pole „Temat raportu” może mieć najwyżej 200 znaków."}
    assert missions_api.limit_checks == 0 and missions_api.research_calls == [] and missions_api.usage == []


def test_zle_kryteria_400_bez_wyszukiwania(missions_api: SimpleNamespace) -> None:
    response = missions_api.client.post(
        "/api/missions/run", json={"missionId": "porownanie", "input": {**COMPARISON_INPUT, "kryteria": "cena"}}
    )
    assert response.status_code == 400
    assert response.json() == {"error": "Podaj od 2 do 5 kryteriów, po przecinku."}
    assert missions_api.research_calls == [] and missions_api.usage == []


def test_limit_429_przed_wyszukiwaniem(missions_api: SimpleNamespace) -> None:
    missions_api.limit_message = "Dzienny limit 10000 tokenów się wyczerpał. Odnowi się o północy."
    response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "Kawa"}})
    assert response.status_code == 429
    assert response.json() == {"error": missions_api.limit_message}
    assert missions_api.research_calls == [] and missions_api.usage == []


def test_nieudana_misja_502_po_polsku_i_zuzycie(missions_api: SimpleNamespace) -> None:
    missions_api.research_error = RuntimeError("openrouter exploded: secret details")
    response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "Kawa"}})
    assert response.status_code == 502
    assert response.json() == {"error": "Misja się nie udała. Spróbuj ponownie za chwilę."}
    assert len(missions_api.usage) == 1 and missions_api.usage[0]["kind"] == "mission"
    assert missions_api.usage[0]["input_tokens"] > 0  # szacunek, bo model nie podał liczby


def test_nieudane_ukladanie_w_pola_zapisuje_zuzycie_z_wyszukiwaniem(missions_api: SimpleNamespace) -> None:
    with structure_agent.override(model=broken_output_model()):
        response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "Kawa"}})
    assert response.status_code == 502
    assert response.json() == {"error": "Misja się nie udała. Spróbuj ponownie za chwilę."}
    assert len(missions_api.usage) == 1 and missions_api.usage[0]["kind"] == "mission"
    # Prawdziwe zużycie (wyszukiwanie 100 + 20 i próby ułożenia), a nie szacunek z formularza.
    assert missions_api.usage[0]["input_tokens"] >= 110 and missions_api.usage[0]["output_tokens"] >= 25


def test_brak_klucza_modelu_500(missions_api: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENROUTER_API_KEY")
    response = missions_api.client.post("/api/missions/run", json={"missionId": "raport", "input": {"temat": "Kawa"}})
    assert response.status_code == 500
    assert "OPENROUTER_API_KEY" in response.json()["error"]
