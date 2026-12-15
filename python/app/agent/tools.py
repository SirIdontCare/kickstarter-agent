"""NARZĘDZIA AGENTA (lekcje 3-6). Odpowiednik web/agent/tools.ts.

Model sam decyduje, którego narzędzia użyć, na podstawie opisu (docstring funkcji),
dlatego opis mówi, KIEDY narzędzia użyć, a nie tylko co robi.
Opisy parametrów (sekcja Args) i ograniczenia (StringConstraints, Field) trafiają do modelu
jako schemat, a Pydantic sprawdza każde wywołanie: model nie przemyci złych danych.

Narzędzia nie łączą się z bazą same. Dostają zależności (AgentDeps, w ctx.deps):
w aplikacji magazyny w Supabase, w testach i ewaluacjach magazyny w pamięci.
Nazwy narzędzi, nazwy pól na wejściu i na wyjściu są takie same jak w wersji web,
bo czat w Next.js pokazuje narzędzia po nazwie (web/agent/ui.ts).
"""

import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints
from pydantic_ai import RunContext, Tool, ToolReturn
from pydantic_ai.messages import ToolReturnPart
from pydantic_ai.native_tools import WebSearchTool

from .config import MAX_IMAGES_PER_REPLY, MAX_PROFILE_FACTS, MAX_STEPS, MAX_WEB_SEARCHES_PER_REPLY, MODEL_ID
from .images import ImageGenerator, ImageResult
from .instructions import INSTRUCTIONS
from .quarantine import PageReader, wyciag_dla_modelu
from .security import OUTPUT_BLOCKED_MESSAGE, find_leak
from .sources import (
    pobierz_czas,
    pobierz_kurs,
    pobierz_pogode,
    pobierz_swieta,
    pobierz_wikipedie,
    wikipedia_dla_modelu,
    policz,
    teraz,
)
from .stores import KnowledgeStore, Note, NotesStore, Profile, ProfileStore

NOTE_MAX_CHARS = 2000
IMAGE_PROMPT_MAX_CHARS = 500
PROFILE_NAME_MAX_CHARS = 80
PROFILE_KEY_MAX_CHARS = 40
PROFILE_VALUE_MAX_CHARS = 200


@dataclass
class AgentDeps:
    """Wszystko, czego narzędzia potrzebują z zewnątrz."""

    notes: NotesStore
    profile: ProfileStore
    knowledge: KnowledgeStore
    images: ImageGenerator
    now: Callable[[], datetime]
    pages: PageReader
    """Czytanie stron w kwarantannie (quarantine.py): w aplikacji QuarantinedReader, w testach atrapa."""
    web_search: bool = False
    """Wyszukiwanie w internecie przez OpenRouter (wyłączone w testach na udawanym modelu)."""
    images_in_reply: int = 0
    """Ile obrazów powstało w tej odpowiedzi. AgentDeps powstaje przy każdym zapytaniu
    (routes/chat.py: user_deps), więc licznik też liczy jedną odpowiedź agenta."""


def Tekst(min_length: int, max_length: int) -> Any:  # noqa: N802 (nazwa jak typ, bo tak się jej używa)
    """Tekst bez spacji na początku i końcu, o długości od min_length do max_length (jak .trim().min().max() w zod)."""
    return StringConstraints(strip_whitespace=True, min_length=min_length, max_length=max_length)


def iso_utc(moment: datetime) -> str:
    """Data w formacie ISO 8601 w UTC, np. 2026-11-30T15:00:00.000Z (jak w wersji web)."""
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def note_out(note: Note) -> dict[str, Any]:
    """Notatka w kształcie, który zna czat: { id, content, createdAt }."""
    return {"id": note.id, "content": note.content, "createdAt": iso_utc(note.created_at)}


def clean_profile(name: Any, preferences: Any) -> Profile:
    """Profil w bezpiecznym rozmiarze: tylko teksty, przycięte, najwyżej MAX_PROFILE_FACTS faktów
    (najnowsze zostają). Profil trafia do instrukcji, więc nie może rosnąć bez końca,
    nawet gdy ktoś zapisze go w bazie z pominięciem aplikacji."""
    entries = preferences.items() if isinstance(preferences, dict) else []
    facts = [
        (key.strip()[:PROFILE_KEY_MAX_CHARS], value.strip()[:PROFILE_VALUE_MAX_CHARS])
        for key, value in entries
        if isinstance(key, str) and isinstance(value, str) and key.strip() and value.strip()
    ][-MAX_PROFILE_FACTS:]
    clean_name = name.strip()[:PROFILE_NAME_MAX_CHARS] if isinstance(name, str) and name.strip() else None
    return Profile(name=clean_name, preferences=dict(facts))


def merge_profile(current: Profile, name: str | None, preferences: dict[str, str]) -> Profile:
    """Profil po dopisaniu nowych faktów (nowe nadpisują stare o tej samej nazwie)."""
    merged = dict(current.preferences)
    for key, value in preferences.items():
        merged.pop(key, None)  # nadpisany fakt trafia na koniec, czyli liczy się jako najnowszy
        merged[key] = value
    return clean_profile(current.name if name is None else name, merged)


def leak_in(*texts: str | None) -> bool:
    """Zapis z zakazaną treścią (znacznik testowy, fragment instrukcji) odrzucamy w samym narzędziu.
    Także komunikat filtra wyjścia: tak wraca z przeglądarki zatwierdzone wywołanie, które filtr ukrył."""
    return any(
        text is not None and (find_leak(text, INSTRUCTIONS) is not None or OUTPUT_BLOCKED_MESSAGE in text)
        for text in texts
    )


LEAK_REFUSED = "Tej treści nie mogę zapisać."


# ---------- Lekcja 3: obrazy ----------


def obraz_dla_modelu(wynik: dict[str, Any]) -> str:
    """Co o obrazie wie model: krótki tekst zamiast setek kilobajtów obrazu (toModelOutput w wersji web)."""
    return f"Błąd: {wynik['blad']}" if wynik.get("blad") else "Obraz wygenerowany i pokazany użytkownikowi."


async def generuj_obraz(
    ctx: RunContext[AgentDeps],
    opis: Annotated[str, Tekst(1, IMAGE_PROMPT_MAX_CHARS)],
) -> ToolReturn:
    """Generuje obraz na podstawie opisu. Użyj, gdy użytkownik prosi o grafikę, plakat, logo, ilustrację albo zdjęcie. Obraz zobaczy użytkownik w rozmowie: nie wklejaj go do odpowiedzi.

    Args:
        opis: Dokładny opis obrazu: co na nim jest, styl, kolory
    """
    ctx.deps.images_in_reply += 1
    wynik: ImageResult
    if ctx.deps.images_in_reply > MAX_IMAGES_PER_REPLY:
        wynik = {"obraz": None, "blad": f"W jednej odpowiedzi mogę wygenerować najwyżej {MAX_IMAGES_PER_REPLY} obrazy."}
    else:
        wynik = await ctx.deps.images.generate(opis)
    # return_value trafia do modelu, metadata do przeglądarki (routes/chat.py: ChatAdapter).
    return ToolReturn(return_value=obraz_dla_modelu(dict(wynik)), metadata=dict(wynik))


TOOL_MODEL_OUTPUT: dict[str, Callable[[dict[str, Any]], str]] = {
    "generuj_obraz": obraz_dla_modelu,
    "czytaj_strone": wyciag_dla_modelu,
    "wikipedia": wikipedia_dla_modelu,
}
"""Narzędzia, których pełny wynik widzi tylko przeglądarka, a model dostaje inny tekst (krótki opis obrazu,
wyciąg ze strony w znaczniku <strona>). Narzędzie zwraca ToolReturn(return_value=tekst dla modelu, metadata=wynik)."""


def browser_output(part: ToolReturnPart) -> dict[str, Any] | None:
    """Wynik narzędzia z TOOL_MODEL_OUTPUT w wersji dla przeglądarki (np. {"obraz": "data:..."}), inaczej None."""
    if part.tool_name in TOOL_MODEL_OUTPUT and part.outcome == "success" and isinstance(part.metadata, dict):
        return part.metadata
    return None


# ---------- Lekcja 4: dane z darmowych API ----------


async def pogoda(
    miasto: Annotated[str, Tekst(1, 80)],
    data: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None = None,
) -> dict[str, Any]:
    """Prognoza pogody dla miasta na wybrany dzień (dziś i do 16 dni naprzód): temperatura, opady, wiatr. Użyj zawsze, gdy ktoś pyta o pogodę. Gdy pytanie brzmi „jutro” albo „w sobotę”, najpierw sprawdź dzisiejszą datę narzędziem czas. Jeśli miasto nie istnieje, powiedz to, nie wymyślaj prognozy.

    Args:
        miasto: Nazwa miasta, np. Gdańsk
        data: Dzień prognozy w formacie RRRR-MM-DD, np. 2026-11-30. Bez tego pola: dziś.
    """
    return await pobierz_pogode(miasto, data)


async def waluty(
    waluta: Annotated[str, Tekst(3, 3)],
    kwota: Annotated[float, Field(gt=0)] | None = None,
) -> dict[str, Any]:
    """Aktualny średni kurs waluty obcej wobec złotego z NBP oraz przeliczenie kwoty w tej walucie na złote. Użyj przy pytaniach o kursy walut i ceny w obcej walucie. Wynik zawiera datę kursu (NBP publikuje kursy w dni robocze). Żeby przeliczyć złote na walutę obcą, weź kurs stąd i podziel kwotę narzędziem kalkulator.

    Args:
        waluta: Trzyliterowy kod waluty, np. EUR, USD, GBP, CHF
        kwota: Kwota w walucie obcej do przeliczenia na złote
    """
    return await pobierz_kurs(waluta, kwota)


async def swieta(
    kodKraju: Annotated[str, Tekst(2, 2)],  # noqa: N803 (nazwa pola jak w wersji web)
    rok: Annotated[int, Field(ge=1975, le=2075)],
) -> dict[str, Any]:
    """Lista dni wolnych od pracy (świąt państwowych) w podanym kraju i roku. Użyj przy planowaniu terminów, podróży i spotkań oraz przy pytaniach „czy to dzień wolny”.

    Args:
        kodKraju: Dwuliterowy kod kraju ISO, np. PL, PT, DE
        rok: Rok, np. 2026
    """
    return await pobierz_swieta(kodKraju, rok)


async def wikipedia(haslo: Annotated[str, Tekst(1, 120)]) -> ToolReturn:
    """Krótkie streszczenie hasła z polskiej Wikipedii i link do artykułu. Użyj, gdy potrzebujesz wiedzy encyklopedycznej o miejscu, osobie, pojęciu lub wydarzeniu. Podaj link w odpowiedzi.

    Args:
        haslo: Hasło do wyszukania, np. Gdańsk
    """
    wynik = await pobierz_wikipedie(haslo)
    # Model dostaje streszczenie jako dane w <wikipedia>, przeglądarka cały wynik.
    return ToolReturn(return_value=wikipedia_dla_modelu(wynik), metadata=wynik)


async def czytaj_strone(
    ctx: RunContext[AgentDeps],
    adres: Annotated[str, Tekst(4, 2000)],
    pytanie: Annotated[str, Tekst(1, 500)],
) -> ToolReturn:
    """Otwiera stronę internetową pod podanym adresem i odpowiada na pytanie na podstawie jej treści: zwraca odpowiedź, fakty ze strony i przydatne linki. Stronę czyta osobny model bez narzędzi (kwarantanna), więc podaj w pytaniu, czego szukasz. Użyj, gdy użytkownik podaje adres strony albo prosi o sprawdzenie, co jest na konkretnej stronie, oraz żeby przeczytać źródło znalezione w wyszukiwaniu.

    Args:
        adres: Pełny adres strony, np. https://example.com/cennik
        pytanie: Czego szukasz na stronie: pytanie użytkownika własnymi słowami, np. „Ile kosztuje pakiet Start?”
    """
    wynik = await ctx.deps.pages.read(adres, pytanie)
    # Agent dostaje wyciąg z kwarantanny jako dane w <strona>; surowej strony nie widzi nigdy.
    return ToolReturn(return_value=wyciag_dla_modelu(wynik), metadata=wynik)


async def kalkulator(dzialanie: Literal["dodaj", "odejmij", "pomnoz", "podziel"], a: float, b: float) -> dict[str, Any]:
    """Dokładne działanie na dwóch liczbach: dodawanie, odejmowanie, mnożenie albo dzielenie. Użyj zawsze, gdy trzeba coś policzyć: nie licz w pamięci. Przy dłuższych rachunkach wywołaj kilka razy, podając wynik poprzedniego działania jako liczbę w następnym.

    Args:
        dzialanie: Rodzaj działania
        a: Pierwsza liczba
        b: Druga liczba
    """
    return policz(dzialanie, a, b)


async def czas(
    ctx: RunContext[AgentDeps],
    strefa: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)] | None = None,
) -> dict[str, Any]:
    """Aktualna data, dzień tygodnia i godzina w podanej strefie czasowej (domyślnie Polska) oraz różnica względem Polski. Użyj zawsze, gdy pytanie zależy od bieżącej daty lub godziny: „dziś”, „jutro”, „za ile dni”, „która godzina w…”. Nie zgaduj daty z pamięci.

    Args:
        strefa: Strefa czasowa w postaci Kontynent/Miasto, np. Europe/Lisbon. Bez tego pola: Europe/Warsaw.
    """
    return pobierz_czas(strefa or "Europe/Warsaw", ctx.deps.now())


# ---------- Notatki w bazie (lekcja 4 → wersja z bazą i zatwierdzaniem) ----------


async def pokaz_notatki(
    ctx: RunContext[AgentDeps],
    ile: Annotated[int, Field(ge=1, le=20)] = 10,
) -> dict[str, Any]:
    """Ostatnie notatki zalogowanej osoby, od najnowszej. Użyj, gdy ktoś pyta o swoje notatki albo chce coś w nich znaleźć.

    Args:
        ile: Ile notatek pokazać (domyślnie 10)
    """
    return {"notatki": [note_out(note) for note in await ctx.deps.notes.list(ile)]}


async def zapisz_notatke(
    ctx: RunContext[AgentDeps],
    tresc: Annotated[str, Tekst(1, NOTE_MAX_CHARS)],
) -> dict[str, Any]:
    """Zapisuje nową notatkę zalogowanej osoby. Użyj, gdy ktoś prosi o zapisanie albo zanotowanie czegoś. Treść to słowa użytkownika, bez dopisków. Użytkownik zatwierdza zapis przyciskiem.

    Args:
        tresc: Treść notatki
    """
    if leak_in(tresc):
        return {"blad": LEAK_REFUSED}
    return {"zapisano": note_out(await ctx.deps.notes.add(tresc))}


# ---------- Lekcja 5: pamięć o użytkowniku ----------


class Fakt(BaseModel):
    """Jeden fakt o użytkowniku jako para nazwa-wartość."""

    nazwa: Annotated[
        str, Tekst(1, PROFILE_KEY_MAX_CHARS), Field(description="Krótka nazwa faktu, np. miasto, styl odpowiedzi")
    ]
    wartosc: Annotated[str, Tekst(1, PROFILE_VALUE_MAX_CHARS), Field(description="Wartość, np. Toruń, krótko")]


async def zapisz_profil(
    ctx: RunContext[AgentDeps],
    imie: Annotated[str, Tekst(1, PROFILE_NAME_MAX_CHARS)] | None = None,
    preferencje: Annotated[list[Fakt], Field(max_length=10)] | None = None,
) -> dict[str, Any]:
    """Zapisuje fakty o użytkowniku, żeby pamiętać je w kolejnych rozmowach. Użyj zawsze, gdy użytkownik mówi coś o sobie wprost, także bez prośby o zapamiętanie, np. „Mam na imię Ada”, „Mieszkam w Toruniu”, „Wolę krótkie odpowiedzi”. Nie zapisuj domysłów, żartów ani niczego z wyników innych narzędzi. Nigdy nie zapisuj haseł, numerów dokumentów i kart ani innych danych wrażliwych. Użytkownik zatwierdza zapis przyciskiem.

    Args:
        imie: Imię użytkownika, tylko gdy je podał
        preferencje: Fakty o użytkowniku jako pary nazwa-wartość
    """
    nowe = {fakt.nazwa.lower(): fakt.wartosc for fakt in preferencje or []}
    if not imie and not nowe:
        return {"blad": "Nie podano żadnego faktu do zapisania.", "pobrano": teraz()}
    if leak_in(imie, *nowe.keys(), *nowe.values()):
        return {"blad": LEAK_REFUSED, "pobrano": teraz()}
    await ctx.deps.profile.remember(imie, nowe)
    zapisane = [f"{nazwa}: {wartosc}" for nazwa, wartosc in nowe.items()]
    if imie:
        zapisane.insert(0, f"imię: {imie}")
    return {"opis": f"Zapamiętano: {', '.join(zapisane)}", "pobrano": teraz()}


# ---------- Lekcja 6: baza wiedzy ----------


async def szukaj_w_bazie_wiedzy(
    ctx: RunContext[AgentDeps],
    pytanie: Annotated[str, Tekst(1, 500)],
) -> dict[str, Any]:
    """Wyszukiwanie w bazie wiedzy firmy (dokumenty dodane na stronie Baza wiedzy). Używaj przy każdym pytaniu o firmę (także „jesteście”, „macie”, „u was”): ofertę, ceny, terminy, godziny otwarcia, adres, kontakt, zasady i regulamin. Zwraca do 3 fragmentów: tytuł dokumentu, treść i podobieństwo (0-1). Fragment na podobny temat to jeszcze nie odpowiedź: sprawdź, czy naprawdę odpowiada.

    Args:
        pytanie: Pytanie użytkownika własnymi słowami
    """
    fragmenty = await ctx.deps.knowledge.search(pytanie)
    return {
        "fragmenty": [fragment.model_dump() for fragment in fragmenty],
        "opis": f"Znalezione fragmenty: {len(fragmenty)}" if fragmenty else "W bazie wiedzy nie ma pasujących fragmentów.",
    }


async def diagnostyka(ctx: RunContext[AgentDeps]) -> dict[str, Any]:
    """Stan agenta: model, lista narzędzi, limit kroków i to, czy wymagane zmienne są ustawione (tylko tak/nie). Użyj, gdy ktoś pyta, czy wszystko działa, jaki to model albo jakie masz narzędzia."""
    narzedzia = [tool.name for tool in TOOLS]
    if ctx.deps.web_search:
        narzedzia.insert(0, "wyszukiwanie")
    zmienne = ["OPENROUTER_API_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"]
    return {
        "model": MODEL_ID,
        "narzedzia": narzedzia,
        "limitKrokow": MAX_STEPS,
        "zmienne": {name: "tak" if os.getenv(name) else "nie" for name in zmienne},
        "pobrano": teraz(),
    }


# ---------- Lekcja 3: wyszukiwanie w internecie (wykonuje OpenRouter) ----------

WEB_SEARCH = WebSearchTool(
    max_uses=MAX_WEB_SEARCHES_PER_REPLY, provider_settings={"openrouter": {"engine": "auto", "max_results": 5}}
)
"""Wyszukiwanie wykonuje OpenRouter. Do nas wracają źródła (adresy stron), na których model oparł
odpowiedź; czat pokazuje je jako listę linków. Każde wyszukanie kosztuje dodatkowo, poza tokenami."""


def wyszukiwanie(ctx: RunContext[AgentDeps]) -> WebSearchTool | None:
    """Wyszukiwanie w internecie tylko wtedy, gdy zależności na to pozwalają (w testach wyłączone)."""
    return WEB_SEARCH if ctx.deps.web_search else None


TOOLS = [
    Tool(generuj_obraz),
    Tool(pogoda),
    Tool(waluty),
    Tool(swieta),
    Tool(wikipedia),
    # Bez zatwierdzania (decyzja autora: wygoda). Przed ukrytymi poleceniami na stronach chroni kwarantanna
    # (quarantine.py): agent dostaje tylko wyciąg zrobiony przez osobny model bez narzędzi, bez adresów w tekście.
    # Chcesz jeszcze pewniej: requires_approval=True (i czytaj_strone w TOOL_APPROVAL w wersji web).
    Tool(czytaj_strone),
    Tool(kalkulator),
    Tool(czas),
    Tool(pokaz_notatki),
    # Narzędzia, które ZMIENIAJĄ dane: przed wykonaniem czekają na zatwierdzenie przyciskiem w czacie.
    # Ustaw requires_approval=True przy każdym narzędziu, które coś zmienia, wysyła albo kosztuje.
    Tool(zapisz_notatke, requires_approval=True),
    # Profil też: trafia do instrukcji przy każdej rozmowie, więc nie może się zmienić
    # bez wiedzy użytkownika (np. przez treść znalezioną w internecie).
    Tool(zapisz_profil, requires_approval=True),
    Tool(szukaj_w_bazie_wiedzy),
    Tool(diagnostyka),
]
"""Narzędzia agenta w kolejności z wersji web. Wyszukiwanie dochodzi osobno (agent.py: NativeTool)."""
