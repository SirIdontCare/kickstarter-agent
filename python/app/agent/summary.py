"""TYPOWANY WYNIK: podsumowanie rozmowy.

Zamiast swobodnego tekstu model zwraca obiekt w kształcie klasy Podsumowanie.
Pydantic sprawdza wynik; gdy się nie zgadza, Pydantic AI prosi model o poprawkę.
Ten sam wzór przyda się wszędzie, gdzie odpowiedź trafia dalej do kodu:
wyciągnięcie zamówienia z maila, ocena zgłoszenia, dane do tabeli.
W wersji web to samo robi schemat zod: web/agent/summary.ts.
"""

from typing import Any

from pydantic import BaseModel, Field
from pydantic_ai import Agent, RunUsage

from .config import MODEL_ID


class Podsumowanie(BaseModel):
    temat: str = Field(min_length=1, max_length=120, description="Temat rozmowy w kilku słowach")
    najwazniejsze: list[str] = Field(max_length=5, description="Najważniejsze ustalenia, najwyżej 5 krótkich punktów")
    nastepne_kroki: list[str] = Field(max_length=5, description="Co użytkownik może zrobić dalej, najwyżej 5 punktów")


summary_agent = Agent(
    f"openrouter:{MODEL_ID}",
    output_type=Podsumowanie,
    instructions=(
        "Podsumowujesz rozmowę użytkownika z asystentem. Piszesz po polsku, krótko. "
        "Opierasz się wyłącznie na treści rozmowy. Gdy czegoś w niej nie ma, zostawiasz pustą listę."
    ),
    defer_model_check=True,
)

MAX_TRANSCRIPT_CHARS = 12_000
"""Najwięcej znaków rozmowy wysyłanych do podsumowania (ostatnie, najnowsze)."""


def transcript_of(messages: list[dict[str, Any]]) -> str:
    """Rozmowa (wiadomości w formacie AI SDK) jako zwykły tekst: tylko treść, bez danych narzędzi."""
    lines: list[str] = []
    for message in messages:
        parts = message.get("parts") or []
        text = "\n".join(
            part["text"].strip()
            for part in parts
            if isinstance(part, dict) and part.get("type") == "text" and str(part.get("text", "")).strip()
        )
        if text:
            who = "Użytkownik" if message.get("role") == "user" else "Asystent"
            lines.append(f"{who}: {text}")
    return "\n\n".join(lines)[-MAX_TRANSCRIPT_CHARS:]


async def summarize(transcript: str, usage: RunUsage | None = None) -> Podsumowanie:
    """Podsumowanie rozmowy. Zużycie tokenów trafia do `usage` (także gdy model zawiedzie)."""
    result = await summary_agent.run(transcript, usage=usage)
    return result.output
