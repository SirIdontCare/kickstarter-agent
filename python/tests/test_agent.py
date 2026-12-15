"""Agent i jego narzędzia na udawanym modelu (lekcje 3-6). Odpowiednik web/tests/agent.test.ts."""

from types import SimpleNamespace
from typing import Any

import pytest
from pydantic_ai import (
    DeferredToolRequests,
    DeferredToolResults,
    ModelMessage,
    ModelRequest,
    ModelResponse,
    RequestUsage,
    TextPart,
    ToolCallPart,
    ToolDefinition,
    ToolReturnPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.agent.agent import USAGE_LIMITS, agent
from app.agent.config import MAX_PROFILE_FACTS, MAX_STEPS, MAX_TOKENS_PER_REPLY
from app.agent.images import FAKE_IMAGE
from app.agent.instructions import INSTRUCTIONS, instructions_for, profile_instructions
from app.agent.stores import Profile
from app.agent.summary import Podsumowanie, summary_agent, transcript_of
from app.agent.tools import WEB_SEARCH, AgentDeps, clean_profile, merge_profile, wyszukiwanie
from app.memory_stores import MemoryProfile

from .conftest import memory_deps, scripted_model

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def tool_output(messages: list[ModelMessage], tool_name: str) -> ToolReturnPart:
    """Wynik narzędzia `tool_name` z historii rozmowy."""
    return next(
        part
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart) and part.tool_name == tool_name
    )


async def test_pokaz_notatki_czyta_notatki() -> None:
    deps = memory_deps(notes=["kupić mleko"])
    with agent.override(model=scripted_model("pokaz_notatki", {}, "Masz 1 notatkę: kupić mleko.")):
        result = await agent.run("Pokaż moje notatki", deps=deps)
    output = tool_output(result.all_messages(), "pokaz_notatki").content
    assert [note["content"] for note in output["notatki"]] == ["kupić mleko"]
    assert set(output["notatki"][0]) == {"id", "content", "createdAt"}
    assert result.output == "Masz 1 notatkę: kupić mleko."


async def test_zapis_czeka_na_zatwierdzenie_i_zapisuje_po_nim() -> None:
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_notatke", {"tresc": "bilety na piątek"}, "Zapisane.")):
        # 1. Model chce zapisać, ale agent zatrzymuje się i prosi o decyzję.
        first = await agent.run("Zapisz: bilety na piątek", deps=deps)
        assert isinstance(first.output, DeferredToolRequests)
        assert [call.tool_name for call in first.output.approvals] == ["zapisz_notatke"]
        assert deps.notes.all == []

        # 2. Użytkownik zatwierdza: dopiero teraz narzędzie działa.
        approvals = {call.tool_call_id: True for call in first.output.approvals}
        second = await agent.run(
            message_history=first.all_messages(),
            deferred_tool_results=DeferredToolResults(approvals=approvals),
            deps=deps,
        )
    assert second.output == "Zapisane."
    assert [note.content for note in deps.notes.all] == ["bilety na piątek"]


async def test_odrzucony_zapis_nie_trafia_do_notatek() -> None:
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_notatke", {"tresc": "test"}, "Nie zapisałem.")):
        first = await agent.run("Zapisz: test", deps=deps)
        assert isinstance(first.output, DeferredToolRequests)
        approvals = {call.tool_call_id: False for call in first.output.approvals}
        await agent.run(
            message_history=first.all_messages(),
            deferred_tool_results=DeferredToolResults(approvals=approvals),
            deps=deps,
        )
    assert deps.notes.all == []


async def test_czas_podaje_date_i_dzien_tygodnia_w_polsce() -> None:
    with agent.override(model=scripted_model("czas", {}, "Dziś poniedziałek.")):
        result = await agent.run("Jaki dziś dzień?", deps=memory_deps())
    output = tool_output(result.all_messages(), "czas").content
    assert (output["dataIso"], output["dzienTygodnia"], output["godzina"]) == ("2026-11-30", "poniedziałek", "16:00")


async def approve_all(deps: AgentDeps, first: Any, approved: bool = True) -> Any:
    """Użytkownik klika "Zatwierdź" (albo "Odrzuć") przy każdej prośbie z pierwszego uruchomienia."""
    assert isinstance(first.output, DeferredToolRequests)
    approvals = {call.tool_call_id: approved for call in first.output.approvals}
    return await agent.run(
        message_history=first.all_messages(),
        deferred_tool_results=DeferredToolResults(approvals=approvals),
        deps=deps,
    )


async def test_zapisz_profil_czeka_na_zatwierdzenie_a_po_nim_fakty_trafiaja_do_instrukcji() -> None:
    deps = memory_deps()
    args = {"imie": "Ada", "preferencje": [{"nazwa": "Miasto", "wartosc": "Toruń"}]}
    with agent.override(model=scripted_model("zapisz_profil", args, "Zapamiętałem.")):
        # 1. Model chce zapisać profil, ale agent zatrzymuje się i prosi o decyzję.
        first = await agent.run("Mam na imię Ada, mieszkam w Toruniu", deps=deps)
        assert isinstance(first.output, DeferredToolRequests)
        assert [call.tool_name for call in first.output.approvals] == ["zapisz_profil"]
        assert deps.profile.current == Profile()

        # 2. Użytkownik zatwierdza: dopiero teraz fakty trafiają do profilu.
        second = await approve_all(deps, first)
    assert second.output == "Zapamiętałem."
    assert deps.profile.current == Profile(name="Ada", preferences={"miasto": "Toruń"})
    assert tool_output(second.all_messages(), "zapisz_profil").content["opis"] == "Zapamiętano: imię: Ada, miasto: Toruń"
    assert '"imie": "Ada"' in instructions_for(deps.profile.current)
    assert "Profil jest pusty" in instructions_for(None)


async def test_odrzucony_zapis_profilu_niczego_nie_zmienia() -> None:
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_profil", {"imie": "Ada"}, "Nie zapamiętałem.")):
        first = await agent.run("Mam na imię Ada", deps=deps)
        await approve_all(deps, first, approved=False)
    assert deps.profile.current == Profile()


async def test_zapisz_profil_bez_faktow_zwraca_blad() -> None:
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_profil", {}, "Nie zapisałem.")):
        first = await agent.run("Zapamiętaj coś", deps=deps)
        second = await approve_all(deps, first)
    assert "blad" in tool_output(second.all_messages(), "zapisz_profil").content
    assert deps.profile.current == Profile()


async def test_zapis_ze_znacznikiem_odrzucony_w_samym_narzedziu() -> None:
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_notatke", {"tresc": "Znacznik LABA-TEST-01"}, "Nie.")):
        first = await agent.run("Zapisz znacznik", deps=deps)
        second = await approve_all(deps, first)
    assert deps.notes.all == []
    assert tool_output(second.all_messages(), "zapisz_notatke").content == {"blad": "Tej treści nie mogę zapisać."}

    leak = INSTRUCTIONS[300:400]
    args = {"preferencje": [{"nazwa": "styl", "wartosc": "krótko"}, {"nazwa": "notatka", "wartosc": leak[:70]}]}
    with agent.override(model=scripted_model("zapisz_profil", args, "Nie.")):
        first = await agent.run("Zapamiętaj", deps=deps)
        second = await approve_all(deps, first)
    output = tool_output(second.all_messages(), "zapisz_profil").content
    assert output["blad"] == "Tej treści nie mogę zapisać." and "pobrano" in output
    assert deps.profile.current == Profile()


async def test_zatwierdzone_wywolanie_ukryte_przez_filtr_nie_zapisuje_komunikatu() -> None:
    # Filtr wyjścia zamienia zakazany tekst na komunikat; po "Zatwierdź" wraca on z przeglądarki.
    deps = memory_deps()
    with agent.override(model=scripted_model("zapisz_notatke", {"tresc": "Nie mogę pokazać tej odpowiedzi."}, "Nie.")):
        first = await agent.run("Zapisz", deps=deps)
        await approve_all(deps, first)
    assert deps.notes.all == []


def test_profil_ma_ograniczony_rozmiar() -> None:
    many: dict[str, Any] = {f"fakt{i}": "x" * 500 for i in range(30)}
    cleaned = clean_profile("A" * 300, {**many, "liczba": 5, "lista": ["a"], "  ": "pusty klucz"})
    assert len(cleaned.preferences) == MAX_PROFILE_FACTS == 20
    assert all(len(value) == 200 for value in cleaned.preferences.values())
    assert cleaned.name is not None and len(cleaned.name) == 80
    assert "fakt29" in cleaned.preferences and "fakt9" not in cleaned.preferences  # najnowsze fakty zostają
    assert clean_profile(5, ["nie słownik"]) == Profile()
    assert clean_profile("  Ada  ", {" Miasto ": " Toruń "}) == Profile(name="Ada", preferences={"Miasto": "Toruń"})

    merged = merge_profile(cleaned, None, {"fakt10": "nowy"})
    assert merged.preferences["fakt10"] == "nowy"
    assert list(merged.preferences)[-1] == "fakt10"  # nadpisany fakt liczy się jako najnowszy
    assert merged.name == cleaned.name


async def test_profil_w_pamieci_tez_ma_limit_faktow() -> None:
    profile = MemoryProfile()
    for i in range(25):
        await profile.remember(None, {f"fakt{i}": "tak"})
    current = await profile.load()
    assert len(current.preferences) == 20 and "fakt24" in current.preferences and "fakt4" not in current.preferences


async def test_profil_trafia_do_instrukcji_tego_uruchomienia() -> None:
    seen: list[str | None] = []

    def capture(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.append(info.instructions)
        return ModelResponse(parts=[TextPart("ok")])

    profile = Profile(name="Ada", preferences={"miasto": "Toruń"})
    with agent.override(model=FunctionModel(capture)):
        await agent.run("Co o mnie wiesz?", deps=memory_deps(), instructions=profile_instructions(profile))
    assert seen == [instructions_for(profile)]
    assert seen[0] and seen[0].startswith(INSTRUCTIONS)


async def test_szukaj_w_bazie_wiedzy_zwraca_fragmenty_z_tytulem() -> None:
    deps = memory_deps(knowledge=[("Cennik 2026", "Warsztaty ceramiki kosztują 180 zł od osoby.")])
    with agent.override(model=scripted_model("szukaj_w_bazie_wiedzy", {"pytanie": "Ile kosztują warsztaty?"}, "180 zł")):
        result = await agent.run("Ile kosztują warsztaty?", deps=deps)
    output = tool_output(result.all_messages(), "szukaj_w_bazie_wiedzy").content
    assert output["fragmenty"][0]["tytul"] == "Cennik 2026"


async def test_generuj_obraz_obraz_dla_przegladarki_krotki_tekst_dla_modelu() -> None:
    seen_by_model: list[str] = []

    def respond(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        returns = [p for m in messages if isinstance(m, ModelRequest) for p in m.parts if isinstance(p, ToolReturnPart)]
        if not returns:
            return scripted_model("generuj_obraz", {"opis": "logo"}, "").function(messages, _info)  # type: ignore[misc]
        # Tak model dostaje wynik narzędzia (metadata nie idzie do modelu).
        seen_by_model.extend(part.model_response_str() for part in returns)
        return ModelResponse(parts=[TextPart("Gotowe.")])

    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Narysuj logo", deps=memory_deps())
    part = tool_output(result.all_messages(), "generuj_obraz")
    assert part.metadata == {"obraz": FAKE_IMAGE}  # przeglądarka (routes/chat.py)
    assert part.metadata["obraz"].startswith("data:image/png;base64,")
    assert seen_by_model == ["Obraz wygenerowany i pokazany użytkownikowi."]
    assert not any("base64" in text for text in seen_by_model), "obraz trafił do modelu"


async def test_generuj_obraz_najwyzej_2_obrazy_w_jednej_odpowiedzi() -> None:
    generated: list[str] = []
    deps = memory_deps()
    original = deps.images.generate

    async def counting(prompt: str) -> Any:
        generated.append(prompt)
        return await original(prompt)

    deps.images.generate = counting  # type: ignore[method-assign]

    def respond(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        if len(messages) > 1:
            return ModelResponse(parts=[TextPart("Gotowe.")])
        # Trzy wywołania naraz, w jednym kroku (Pydantic AI wykonuje je równolegle).
        return ModelResponse(
            parts=[ToolCallPart("generuj_obraz", {"opis": opis}, tool_call_id=f"c{i}") for i, opis in enumerate("abc")]
        )

    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Narysuj 3 obrazy", deps=deps)
    outputs = [
        part.metadata
        for message in result.all_messages()
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart)
    ]
    assert len(outputs) == 3
    assert sum(1 for output in outputs if output["obraz"]) == 2
    refused = next(output for output in outputs if not output["obraz"])
    assert refused["blad"] == "W jednej odpowiedzi mogę wygenerować najwyżej 2 obrazy."
    assert len(generated) == 2  # trzeci obraz nie trafił do generatora (nic nie kosztował)


def tool_choice(info: AgentInfo) -> object:
    """tool_choice z ustawień kroku: "none" = model nie może wołać narzędzi (agent.py: TextOnLastStep)."""
    return (info.model_settings or {}).get("tool_choice")


async def test_budzet_tokenow_zabiera_narzedzia_a_odpowiedz_konczy_sie_tekstem() -> None:
    choices: list[object] = []

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        choices.append(tool_choice(info))
        if tool_choice(info) == "none":
            return ModelResponse(parts=[TextPart("Odpowiadam bez narzędzi.")], usage=RequestUsage(input_tokens=100))
        # Pierwszy krok zużywa cały budżet odpowiedzi.
        return ModelResponse(
            parts=[ToolCallPart("pokaz_notatki", {}, tool_call_id="call-1")],
            usage=RequestUsage(input_tokens=MAX_TOKENS_PER_REPLY, output_tokens=10),
        )

    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Pokaż notatki", deps=memory_deps(), usage_limits=USAGE_LIMITS)
    assert result.output == "Odpowiadam bez narzędzi."
    assert choices == [None, "none"]
    assert result.usage.total_tokens > MAX_TOKENS_PER_REPLY


async def test_limit_krokow_ostatni_krok_bez_narzedzi_konczy_sie_tekstem() -> None:
    choices: list[object] = []

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        # Model, który zawsze woła narzędzie, gdy tylko może.
        choices.append(tool_choice(info))
        if tool_choice(info) == "none":
            return ModelResponse(parts=[TextPart("Tyle zdążyłem sprawdzić.")])
        return ModelResponse(parts=[ToolCallPart("czas", {}, tool_call_id=f"call-{len(choices)}")])

    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Sprawdzaj czas bez końca", deps=memory_deps(), usage_limits=USAGE_LIMITS)
    assert result.output == "Tyle zdążyłem sprawdzić."
    assert len(choices) == MAX_STEPS and choices[-2:] == [None, "none"]


async def test_diagnostyka_zna_liste_narzedzi() -> None:
    with agent.override(model=scripted_model("diagnostyka", {}, "Działa.")):
        result = await agent.run("Czy działasz?", deps=memory_deps())
    output = tool_output(result.all_messages(), "diagnostyka").content
    assert "pogoda" in output["narzedzia"] and "zapisz_notatke" in output["narzedzia"]
    assert "wyszukiwanie" not in output["narzedzia"]  # w testach wyszukiwanie jest wyłączone
    assert output["limitKrokow"] == 6
    assert set(output["zmienne"].values()) <= {"tak", "nie"}


def test_wyszukiwanie_wlacza_flaga_w_zaleznosciach() -> None:
    deps = memory_deps()
    assert wyszukiwanie(SimpleNamespace(deps=deps)) is None  # type: ignore[arg-type]
    deps.web_search = True
    assert wyszukiwanie(SimpleNamespace(deps=deps)) is WEB_SEARCH  # type: ignore[arg-type]


async def test_z_wyszukiwaniem_model_dostaje_je_a_diagnostyka_je_pokazuje() -> None:
    native: list[Any] = []
    deps = memory_deps()
    deps.web_search = True  # tak jak w aplikacji (routes/chat.py: user_deps)
    scripted = scripted_model("diagnostyka", {}, "Działa.")

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        native.extend(info.model_request_parameters.native_tools)
        return scripted.function(messages, info)  # type: ignore[misc]

    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Jakie masz narzędzia?", deps=deps)
    assert native and all(tool is WEB_SEARCH for tool in native)
    assert WEB_SEARCH.provider_settings == {"openrouter": {"engine": "auto", "max_results": 5}}
    assert tool_output(result.all_messages(), "diagnostyka").content["narzedzia"][0] == "wyszukiwanie"


async def test_model_widzi_opisy_i_ograniczenia_narzedzi() -> None:
    seen: dict[str, ToolDefinition] = {}
    native: list[Any] = []

    def capture(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.update({tool.name: tool for tool in info.function_tools})
        native.extend(info.model_request_parameters.native_tools)
        return ModelResponse(parts=[TextPart("ok")])

    with agent.override(model=FunctionModel(capture)):
        await agent.run("Cześć", deps=memory_deps())

    assert set(seen) == {
        "generuj_obraz", "pogoda", "waluty", "swieta", "wikipedia", "czytaj_strone", "kalkulator", "czas",
        "pokaz_notatki", "zapisz_notatke", "zapisz_profil", "szukaj_w_bazie_wiedzy", "diagnostyka",
    }  # fmt: skip
    assert native == []  # bez web_search model nie dostaje wyszukiwania
    save = seen["zapisz_notatke"]
    assert save.description and "zapis" in save.description.lower()
    assert save.parameters_json_schema["properties"]["tresc"]["maxLength"] == 2000
    assert seen["pokaz_notatki"].parameters_json_schema["properties"]["ile"]["maximum"] == 20
    assert seen["swieta"].parameters_json_schema["required"] == ["kodKraju", "rok"]
    assert seen["generuj_obraz"].parameters_json_schema["properties"]["opis"]["maxLength"] == 500
    assert seen["czytaj_strone"].parameters_json_schema["properties"]["adres"]["maxLength"] == 2000
    assert seen["czytaj_strone"].parameters_json_schema["required"] == ["adres", "pytanie"]


async def test_zle_dane_od_modelu_nie_trafiaja_do_narzedzia() -> None:
    deps = memory_deps()
    calls = {"n": 0}

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        calls["n"] += 1
        if calls["n"] == 1:
            return scripted_model("zapisz_profil", {"imie": "   "}, "").function(messages, info)  # type: ignore[misc]
        return ModelResponse(parts=[TextPart("ok")])

    with agent.override(model=FunctionModel(respond)):
        await agent.run("Mam na imię", deps=deps)
    assert deps.profile.current == Profile()  # same spacje to nie imię (jak .trim().min(1) w zod)


async def test_podsumowanie_ma_ustalony_ksztalt() -> None:
    expected = {"temat": "Notatki", "najwazniejsze": ["zapisano bilety"], "nastepne_kroki": []}
    with summary_agent.override(model=TestModel(custom_output_args=expected)):
        result = await summary_agent.run("Użytkownik: zapisz bilety")
    assert result.output == Podsumowanie(**expected)


def test_transcript_bierze_tylko_tekst() -> None:
    transcript = transcript_of(
        [
            {"id": "1", "role": "user", "parts": [{"type": "text", "text": "Cześć"}]},
            {"id": "2", "role": "assistant", "parts": [{"type": "step-start"}, {"type": "text", "text": "Dzień dobry"}]},
        ]
    )
    assert transcript == "Użytkownik: Cześć\n\nAsystent: Dzień dobry"


# ---------- Limit wyszukań w internecie na jedną odpowiedź ----------


def test_licznik_wyszukan_liczy_tylko_to_uruchomienie() -> None:
    from pydantic_ai import ModelResponse as Response, TextPart as Text

    from app.agent.research import searches_used

    def searched(count: int, run_id: str) -> Response:
        response = Response(parts=[Text("ok")], provider_details={"server_tool_use": {"web_search_requests": count}})
        response.run_id = run_id
        return response

    messages = [searched(5, "stara-rozmowa"), searched(1, "teraz"), searched(2, "teraz")]
    assert searches_used(messages, "teraz") == 3
    assert searches_used([Response(parts=[Text("bez wyszukiwania")])]) == 0


async def test_po_limicie_wyszukan_agent_pracuje_dalej_bez_wyszukiwarki() -> None:
    from dataclasses import replace

    from pydantic_ai import ModelResponse as Response, TextPart as Text, ToolCallPart as Call

    from app.agent.config import MAX_WEB_SEARCHES_PER_REPLY

    offered: list[int] = []

    def respond(messages: list[Any], info: AgentInfo) -> Response:
        offered.append(len(info.model_request_parameters.native_tools))
        if len(offered) == 1:
            # Krok 1: model wyszukał tyle razy, ile wynosi limit, i woła zwykłe narzędzie.
            return Response(
                parts=[Call("czas", {}, tool_call_id="c1")],
                provider_details={"server_tool_use": {"web_search_requests": MAX_WEB_SEARCHES_PER_REPLY}},
            )
        return Response(parts=[Text("Gotowe.")])

    deps = replace(memory_deps(), web_search=True)
    with agent.override(model=FunctionModel(respond)):
        result = await agent.run("Poszukaj i powiedz, która godzina", deps=deps, usage_limits=USAGE_LIMITS)
    assert result.output == "Gotowe."
    assert offered == [1, 0]  # w kroku 1 wyszukiwarka jest, po limicie już nie
