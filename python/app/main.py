"""BACKEND AGENTA: FastAPI + Pydantic AI (wersja B).

Te same endpointy i ten sam format co wersja web (web/app/api/*), dlatego interfejs
w Next.js działa bez zmian. Przełącza go zmienna AGENT_API_URL w web/.env.local.
Pełna lista endpointów i kształt odpowiedzi: docs/KONTRAKT_API.md.

Lokalnie: uv run uvicorn app.main:app --reload --port 8000
Dokumentacja i próby w przeglądarce: http://localhost:8000/docs
"""

import logging
import os
from typing import Any

from fastapi import FastAPI

from .admin import admin_emails
from .agent.config import MODEL_ID
from .auth import is_supabase_configured
from .billing import is_billing_configured
from .errors import install_error_handlers
from .routes import account, admin, automation, billing, chat, knowledge, missions

# Komunikaty aplikacji (logger "agent", np. podsumowanie crona i szczegóły błędów) w logach serwera.
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

app = FastAPI(title="Agent z kursu: backend w Pythonie")
install_error_handlers(app)

for area in (chat, account, knowledge, missions, automation, admin, billing):
    app.include_router(area.router)


@app.get("/api/health")
async def health() -> dict[str, Any]:
    """Diagnoza bez logowania: który mózg odpowiada i czy zmienne są ustawione (tak/nie, bez wartości)."""
    return {
        "ok": True,
        "backend": "python",
        "model": MODEL_ID,
        "openrouterKey": bool(os.getenv("OPENROUTER_API_KEY")),
        "supabase": is_supabase_configured(),
        "supabaseSecret": bool(os.getenv("SUPABASE_SECRET_KEY")),
        "adminEmails": bool(admin_emails()),
        "cronSecret": bool(os.getenv("CRON_SECRET")),
        "webhookSecret": bool(os.getenv("WEBHOOK_SECRET")),
        # Moduł płatności: są STRIPE_SECRET_KEY, STRIPE_PRICE_ID i STRIPE_WEBHOOK_SECRET.
        # Frontend w wersji B czyta to pole, żeby pokazać w menu zakładkę „Plan”.
        "billing": is_billing_configured(),
    }
