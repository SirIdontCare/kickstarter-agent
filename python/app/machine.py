"""DOSTĘP DLA AUTOMATÓW (cron, webhook, lekcja 9). Odpowiednik web/lib/machine.ts.

Automat (harmonogram, inny system) nie loguje się jak człowiek. Pokazuje za to sekret
w nagłówku: Authorization: Bearer <sekret>. Sekret jest w zmiennej środowiskowej
(CRON_SECRET, WEBHOOK_SECRET), nigdy w adresie URL.
Gdy zmiennej nie ma albo nagłówek się nie zgadza: odmowa (401), zanim cokolwiek się wykona.
"""

import hmac
import os
from typing import Annotated, Literal

from fastapi import Depends, Request

from .errors import ApiError

SecretName = Literal["CRON_SECRET", "WEBHOOK_SECRET"]


def has_machine_secret(request: Request, env_name: SecretName) -> bool:
    """Czy zapytanie ma w nagłówku Authorization dokładnie „Bearer <sekret>”."""
    secret = os.getenv(env_name)
    if not secret:
        return False
    expected = f"Bearer {secret}".encode()
    actual = (request.headers.get("authorization") or "").encode()
    # Porównanie w stałym czasie: po czasie odpowiedzi nie da się zgadywać sekretu znak po znaku.
    return hmac.compare_digest(actual, expected)


def require_cron_secret(request: Request) -> None:
    """Bramka endpointu dla harmonogramu: 401 bez poprawnego CRON_SECRET."""
    if not has_machine_secret(request, "CRON_SECRET"):
        raise ApiError(401, "Brak dostępu.")


def require_webhook_secret(request: Request) -> None:
    """Bramka endpointu dla innych systemów: 401 bez poprawnego WEBHOOK_SECRET."""
    if not has_machine_secret(request, "WEBHOOK_SECRET"):
        raise ApiError(401, "Brak dostępu.")


# Gotowe "zależności" do endpointów. Stawiamy je jako PIERWSZY parametr endpointu:
# FastAPI sprawdza zależności po kolei, więc bez sekretu nic dalej się nie wykona.
CronSecret = Annotated[None, Depends(require_cron_secret)]
WebhookSecret = Annotated[None, Depends(require_webhook_secret)]
