"""MISJE (lekcja 8): zadania od danych wejściowych do gotowego wyniku na ekranie.

Agent niczego nie wysyła: wynik to raport albo tabela do przeczytania przez człowieka.

Nową misję dodajesz w JEDNYM miejscu: dopisz obiekt Mission do listy MISSIONS (nazwa, opis,
pola formularza, klasa wyniku, instrukcja i funkcja run). Strona /misje pokaże ją sama.
Ta sama lista jest w wersji web: web/agent/missions.ts.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field
from pydantic_ai import RunUsage
from pydantic_ai.models import Model

from .research import Researcher, Source, add_into, add_usage, structure, web_researcher


class MissionField(BaseModel):
    """Jedno pole formularza misji (tak samo jak w wersji web)."""

    nazwa: str
    etykieta: str
    typ: Literal["text", "textarea"]
    maxDlugosc: int
    wymagane: bool
    podpowiedz: str


@dataclass
class MissionContext:
    """Z czego misja korzysta: wyszukiwanie (krok 1) i opcjonalnie inny model do kroku 2 (w testach)."""

    research: Researcher
    model: Model | None = None
    meter: RunUsage = field(default_factory=RunUsage)
    """Licznik zużycia całej misji: dopisujemy do niego po każdym wywołaniu modelu, także nieudanym."""


@dataclass
class MissionRun:
    """Wynik misji (do pokazania na ekranie) i zużyte tokeny (do limitów)."""

    wynik: BaseModel
    usage: RunUsage


@dataclass
class Mission:
    id: str
    nazwa: str
    opis: str
    pola: list[MissionField]
    run: Callable[[dict[str, str], MissionContext], Awaitable[MissionRun]]


class MissionInputError(Exception):
    """Błąd danych wejściowych misji: komunikat po polsku dla użytkownika (400)."""


# ---------- Misja 1: Raport ----------


class Fakt(BaseModel):
    tekst: str = Field(min_length=1, description="Jeden fakt z notatek")
    zrodla: list[int] = Field(description="Numery źródeł z listy, np. [1, 3]")


class ReportSchema(BaseModel):
    """To, co wypełnia model."""

    podsumowanie: str = Field(min_length=1, description="Dokładnie 3 zdania podsumowania")
    fakty: list[Fakt] = Field(max_length=8, description="4-6 faktów, każdy z numerami źródeł")
    wnioski: list[str] = Field(max_length=3, description="2-3 wnioski: tylko interpretacje, bez nowych faktów")
    nieustalone: list[str] = Field(max_length=5, description="Czego nie udało się ustalić")


class Report(ReportSchema):
    """Gotowy raport: pola od modelu + temat i źródła, które dokłada nasz kod."""

    temat: str
    zrodla: list[Source]


REPORT_INSTRUCTIONS = (
    "Piszesz raport po polsku na podstawie notatek z wyszukiwania. Fakty bierzesz WYŁĄCZNIE z notatek i przy każdym "
    "podajesz numery źródeł z listy (tylko numery, które są na liście). Fakt bez źródła pomiń. Wnioski to interpretacje. "
    "Czego notatki nie mówią, wpisz do „nieustalone”. Gdy nie ma źródeł, napisz to w podsumowaniu."
)


async def run_report(values: dict[str, str], ctx: MissionContext) -> MissionRun:
    temat = values["temat"]
    research = await ctx.research(f"Zbierz aktualne informacje na temat: {temat}")
    add_into(ctx.meter, research.usage)
    wynik, usage = await structure(
        ReportSchema, REPORT_INSTRUCTIONS, research, f"Raport na temat: {temat}", ctx.model, ctx.meter
    )

    # Zostają tylko numery źródeł, które naprawdę są na liście. Fakt bez źródła wypada.
    numbers = {source.nr for source in research.zrodla}
    fakty: list[Fakt] = []
    for fakt in wynik.fakty:
        zrodla = [nr for nr in dict.fromkeys(fakt.zrodla) if nr in numbers]  # dict.fromkeys usuwa powtórki
        if zrodla:
            fakty.append(Fakt(tekst=fakt.tekst, zrodla=zrodla))

    result = Report(
        podsumowanie=wynik.podsumowanie,
        fakty=fakty,
        wnioski=wynik.wnioski,
        nieustalone=wynik.nieustalone,
        temat=temat,
        zrodla=research.zrodla,
    )
    return MissionRun(wynik=result, usage=add_usage(research.usage, usage))


report = Mission(
    id="raport",
    nazwa="Raport",
    opis="Agent szuka informacji w internecie i pisze raport z faktami, wnioskami i źródłami.",
    pola=[
        MissionField(
            nazwa="temat",
            etykieta="Temat raportu",
            typ="text",
            maxDlugosc=200,
            wymagane=True,
            podpowiedz="np. Rynek kawiarni specialty w Polsce w 2026",
        ),
    ],
    run=run_report,
)


# ---------- Misja 2: Porównanie trzech firm ----------

NO_DATA = "brak danych"


class ComparisonSchema(BaseModel):
    """To, co wypełnia model."""

    tabela: list[list[str]] = Field(
        description="Wiersze = kryteria (w podanej kolejności), kolumny = firmy (w podanej kolejności). "
        "Brak informacji: „brak danych”."
    )
    rekomendacja: str | None = Field(description="„Najlepszy wybór, jeśli zależy Ci na …” albo null, gdy brakuje danych")
    uzasadnienie: str = Field(description="Jedno zdanie uzasadnienia, wynikające z tabeli")


class Comparison(BaseModel):
    """Gotowe porównanie. tabela[i][j] = kryterium i, firma j."""

    firmy: list[str]
    kryteria: list[str]
    tabela: list[list[str]]
    rekomendacja: str | None
    uzasadnienie: str
    zrodla: list[Source]


COMPARISON_INSTRUCTIONS = (
    "Porównujesz trzy firmy lub produkty według tych samych kryteriów, tylko na podstawie notatek. "
    f"Gdy notatki czegoś nie mówią, wpisz „{NO_DATA}”: nie zgaduj i nie wpisuj zera. Rekomendacja wynika z tabeli "
    "i ma warunek: „najlepszy wybór, jeśli zależy Ci na …”. Gdy w tabeli jest dużo braków, rekomendacja = null."
)

TOO_LITTLE_DATA = "W tabeli brakuje zbyt wielu danych, żeby rzetelnie coś polecić."


def parse_criteria(raw: str) -> list[str]:
    """Kryteria po przecinku: od 2 do 5, bez pustych."""
    criteria = [item.strip() for item in raw.split(",") if item.strip()]
    if len(criteria) < 2 or len(criteria) > 5:
        raise MissionInputError("Podaj od 2 do 5 kryteriów, po przecinku.")
    return criteria


async def run_comparison(values: dict[str, str], ctx: MissionContext) -> MissionRun:
    firmy = [values["firma1"], values["firma2"], values["firma3"]]
    # Kryteria sprawdzamy PRZED wyszukiwaniem: zły formularz nic nie kosztuje.
    kryteria = parse_criteria(values["kryteria"])
    research = await ctx.research(f"Znajdź informacje o: {', '.join(firmy)}. Dla każdej sprawdź: {', '.join(kryteria)}.")
    add_into(ctx.meter, research.usage)
    zadanie = f"Firmy (kolumny): {' | '.join(firmy)}\nKryteria (wiersze): {' | '.join(kryteria)}"
    wynik, usage = await structure(ComparisonSchema, COMPARISON_INSTRUCTIONS, research, zadanie, ctx.model, ctx.meter)

    # Tabela zawsze ma kształt kryteria × firmy; brakujące albo puste komórki = brak danych.
    def cell(row: int, col: int) -> str:
        row_cells = wynik.tabela[row] if row < len(wynik.tabela) else []
        value = row_cells[col] if col < len(row_cells) else ""
        return value.strip() or NO_DATA

    tabela = [[cell(row, col) for col in range(len(firmy))] for row in range(len(kryteria))]
    cells = [value for row in tabela for value in row]
    missing = sum(1 for value in cells if value.lower() == NO_DATA)
    # Za dużo braków albo żadnego źródła: nie polecamy niczego.
    too_little = missing > len(cells) / 2 or not research.zrodla

    result = Comparison(
        firmy=firmy,
        kryteria=kryteria,
        tabela=tabela,
        rekomendacja=None if too_little else wynik.rekomendacja,
        uzasadnienie=TOO_LITTLE_DATA if too_little else wynik.uzasadnienie,
        zrodla=research.zrodla,
    )
    return MissionRun(wynik=result, usage=add_usage(research.usage, usage))


comparison = Mission(
    id="porownanie",
    nazwa="Porównanie trzech firm",
    opis="Agent szuka informacji o trzech firmach lub produktach i porównuje je w tabeli według Twoich kryteriów.",
    pola=[
        MissionField(nazwa="firma1", etykieta="Firma lub produkt 1", typ="text", maxDlugosc=80, wymagane=True, podpowiedz="np. Notion"),
        MissionField(nazwa="firma2", etykieta="Firma lub produkt 2", typ="text", maxDlugosc=80, wymagane=True, podpowiedz="np. Trello"),
        MissionField(nazwa="firma3", etykieta="Firma lub produkt 3", typ="text", maxDlugosc=80, wymagane=True, podpowiedz="np. Asana"),
        MissionField(
            nazwa="kryteria",
            etykieta="Kryteria (po przecinku, 2-5)",
            typ="text",
            maxDlugosc=200,
            wymagane=True,
            podpowiedz="np. cena, darmowy plan, aplikacja mobilna",
        ),
    ],
    run=run_comparison,
)


MISSIONS: list[Mission] = [report, comparison]
"""Wszystkie misje. Nową dopisz tutaj (i w web/agent/missions.ts)."""


def find_mission(mission_id: Any) -> Mission | None:
    return next((mission for mission in MISSIONS if mission.id == mission_id), None)


def validate_mission_input(mission: Mission, raw: Any) -> dict[str, str]:
    """Sprawdza pola formularza misji i zwraca oczyszczone wartości albo zgłasza MissionInputError."""
    data = raw if isinstance(raw, dict) else {}
    clean: dict[str, str] = {}
    for field in mission.pola:
        value = data.get(field.nazwa)
        value = value.strip() if isinstance(value, str) else ""
        if field.wymagane and not value:
            raise MissionInputError(f"Uzupełnij pole „{field.etykieta}”.")
        if len(value) > field.maxDlugosc:
            raise MissionInputError(f"Pole „{field.etykieta}” może mieć najwyżej {field.maxDlugosc} znaków.")
        clean[field.nazwa] = value
    return clean


def default_mission_context() -> MissionContext:
    """Prawdziwe wyszukiwanie w internecie (w testach podmieniane na atrapę) i pusty licznik zużycia."""
    return MissionContext(research=web_researcher())
