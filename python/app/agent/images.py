"""GENEROWANIE OBRAZÓW (lekcja 3) przez model obrazów w OpenRouter.

Odpowiednik web/lib/images.ts. Obraz wraca jako adres data:image/...;base64 i trafia
do przeglądarki. Model rozmowy dostaje tylko krótką informację (obraz to dużo tokenów),
a w historii rozmowy obrazu nie zapisujemy (app/messages.py), bo to setki kilobajtów.
Każde wywołanie trafia do usage_log (rodzaj "image"), więc liczy się do limitu godzinowego
i jest widoczne na dashboardzie, także gdy się nie uda.

Narzędzie generuj_obraz (tools.py) nie łączy się z modelem samo: dostaje generator
w zależnościach (AgentDeps.images). W aplikacji to OpenRouterImages(db), w testach FakeImages.
"""

import logging
import os
from typing import NotRequired, Protocol, TypedDict

import anyio
import httpx
from postgrest import AsyncPostgrestClient

from .. import limits
from .config import IMAGE_MODEL_ID

log = logging.getLogger("agent")

OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"

IMAGE_ERROR = "Nie udało się wygenerować obrazu. Model obrazów może być teraz niedostępny."


class ImageResult(TypedDict):
    """Wynik generowania: obraz jako adres data: albo None i opis błędu."""

    obraz: str | None
    blad: NotRequired[str]


class ImageGenerator(Protocol):
    """Generator obrazów (model obrazów przez OpenRouter)."""

    async def generate(self, prompt: str) -> ImageResult: ...


class OpenRouterImages:
    """Obraz z modelu IMAGE_MODEL_ID. Zapytanie jak do zwykłego czatu, ale z prośbą o obraz
    ("modalities": ["image", "text"]). Obraz wraca w choices[0].message.images[0].image_url.url.

    db to klient zalogowanej osoby: tym klientem zapisujemy zużycie w usage_log (RLS).
    """

    def __init__(self, db: AsyncPostgrestClient) -> None:
        self.db = db

    async def generate(self, prompt: str) -> ImageResult:
        input_tokens = output_tokens = 0
        try:
            data = await self._request(prompt)
            usage = data.get("usage") or {}
            input_tokens = int(usage.get("prompt_tokens") or 0)
            output_tokens = int(usage.get("completion_tokens") or 0)
            url = data["choices"][0]["message"]["images"][0]["image_url"]["url"]
            if not isinstance(url, str) or not url.startswith("data:image/"):
                raise ValueError("Model obrazów nie zwrócił obrazu w postaci data:image/...")
            return {"obraz": url}
        except Exception:
            # Szczegóły tylko do logów serwera; użytkownik (i model) dostaje krótki komunikat.
            log.exception("Nie udało się wygenerować obrazu")
            return {"obraz": None, "blad": IMAGE_ERROR}
        finally:
            # Zapis zużycia także po błędzie i po przerwaniu odpowiedzi (shield), jak record_usage w limits.py.
            # Nieudany zapis trafia tylko do logów: nie psuje narzędzia.
            with anyio.CancelScope(shield=True):
                try:
                    await limits.log_usage(
                        self.db,
                        kind="image",
                        model=IMAGE_MODEL_ID,
                        input_tokens=input_tokens,
                        output_tokens=output_tokens,
                    )
                except Exception:
                    log.exception("Nie udało się zapisać zużycia (obraz)")

    async def _request(self, prompt: str) -> dict[str, object]:
        """Jedno zapytanie do OpenRouter; odpowiedź JSON albo wyjątek."""
        key = os.getenv("OPENROUTER_API_KEY")
        if not key:
            raise RuntimeError("Brak OPENROUTER_API_KEY.")
        async with httpx.AsyncClient(timeout=90) as client:
            response = await client.post(
                OPENROUTER_CHAT_URL,
                headers={"Authorization": f"Bearer {key}"},
                json={
                    "model": IMAGE_MODEL_ID,
                    "messages": [{"role": "user", "content": prompt}],
                    "modalities": ["image", "text"],
                },
            )
        response.raise_for_status()
        return response.json()


FAKE_IMAGE = "data:image/png;base64,iVBORw0KGgo="
"""Maleńki „obrazek” do testów i ewaluacji."""


class FakeImages:
    """Generator do testów: zwraca maleńki obrazek bez łączenia się z modelem (i bez zapisu zużycia)."""

    async def generate(self, prompt: str) -> ImageResult:
        return {"obraz": FAKE_IMAGE}
