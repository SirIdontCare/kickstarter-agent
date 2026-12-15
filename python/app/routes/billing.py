"""PŁATNOŚCI (moduł opcjonalny, docs/PLATNOSCI.md): GET /api/billing, POST /api/billing/checkout,
POST /api/billing/portal, POST /api/billing/webhook.

Kontrakt: docs/KONTRAKT_API.md. Odpowiednik w wersji web: web/app/api/billing/*.

  GET  /api/billing           plan zalogowanej osoby; moduł wyłączony = { enabled: false }
  POST /api/billing/checkout  adres strony płatności Stripe → { url }
  POST /api/billing/portal    adres panelu Stripe (karta, faktury, rezygnacja) → { url }
  POST /api/billing/webhook   zdarzenia ze Stripe; dostęp tylko z poprawnym podpisem Stripe-Signature
"""

import logging
from typing import Any

from fastapi import APIRouter, Request

from .. import billing
from ..admin import is_admin_email
from ..admin_db import ADMIN_DB_MISSING, admin_client, is_admin_db_configured
from ..auth import User, UserDb
from ..errors import ApiError

log = logging.getLogger("agent")

router = APIRouter()

MAX_BODY_BYTES = 1_000_000


async def own_subscription(db: UserDb, user_id: str) -> dict[str, Any] | None:
    try:
        return await billing.read_subscription(db, user_id)
    except Exception:
        log.exception("Nie udało się wczytać planu")
        raise ApiError(503, billing.BILLING_CHECK_FAILED) from None


def require_billing() -> str:
    """Moduł musi być włączony (404), a backend znać adres aplikacji (500). Zwraca ten adres."""
    if not billing.is_billing_configured():
        raise ApiError(404, billing.BILLING_OFF)
    site = billing.site_url()
    if not site:
        raise ApiError(500, billing.SITE_URL_MISSING)
    return site


@router.get("/api/billing")
async def billing_status(user: User, db: UserDb) -> dict[str, Any]:
    if not billing.is_billing_configured():
        return {"enabled": False}
    row = await own_subscription(db, user.id)
    # Cena prosto ze Stripe, żeby strona nie pokazywała innej kwoty niż płatność. Bez niej strona i tak działa.
    price = None
    try:
        price = billing.format_price(await billing.stripe_client().v1.prices.retrieve_async(billing.env("STRIPE_PRICE_ID")))
    except Exception:
        log.exception("Nie udało się pobrać ceny ze Stripe")
    return {
        "enabled": True,
        "admin": is_admin_email(user.email),
        "active": billing.has_access(row),
        "status": row["status"] if row else None,
        "currentPeriodEnd": row["current_period_end"] if row else None,
        "cancelAtPeriodEnd": bool(row and row["cancel_at_period_end"]),
        "price": price,
    }


@router.post("/api/billing/checkout")
async def checkout(user: User, db: UserDb) -> dict[str, str]:
    site = require_billing()
    row = await own_subscription(db, user.id)
    if billing.has_access(row):
        raise ApiError(409, "Masz już aktywny plan. Zmienisz go przyciskiem „Zarządzaj planem”.")
    params = billing.checkout_params(
        user_id=user.id,
        email=user.email,
        customer_id=row["stripe_customer_id"] if row else None,
        price_id=billing.env("STRIPE_PRICE_ID"),
        site=site,
    )
    try:
        session = await billing.stripe_client().v1.checkout.sessions.create_async(params)  # type: ignore[arg-type]
    except Exception:
        log.exception("Nie udało się utworzyć płatności")
        raise ApiError(502, "Nie udało się otworzyć płatności. Spróbuj ponownie.") from None
    if not session.url:
        log.error("Stripe nie zwrócił adresu płatności")
        raise ApiError(502, "Nie udało się otworzyć płatności. Spróbuj ponownie.")
    return {"url": session.url}


@router.post("/api/billing/portal")
async def portal(user: User, db: UserDb) -> dict[str, str]:
    site = require_billing()
    row = await own_subscription(db, user.id)
    if not row:
        raise ApiError(400, "Nie masz jeszcze planu.")
    try:
        session = await billing.stripe_client().v1.billing_portal.sessions.create_async(
            {"customer": row["stripe_customer_id"], "return_url": f"{site}/plan", "locale": "pl"}  # type: ignore[arg-type]
        )
    except Exception:
        log.exception("Nie udało się otworzyć panelu Stripe")
        raise ApiError(
            502, "Nie udało się otworzyć panelu planu. Czy w Stripe włączono Customer Portal (docs/PLATNOSCI.md)?"
        ) from None
    return {"url": session.url}


@router.post("/api/billing/webhook")
async def webhook(request: Request) -> dict[str, Any]:
    """Bez poprawnego podpisu: 401. Błąd zapisu = 500, wtedy Stripe ponowi zdarzenie.
    Zdarzenie przyjęte drugi raz niczego nie psuje."""
    signature = request.headers.get("stripe-signature")
    if not signature:
        raise ApiError(401, "Brak dostępu.")
    if not billing.is_billing_configured():
        raise ApiError(404, billing.BILLING_OFF)
    if not is_admin_db_configured():
        raise ApiError(500, ADMIN_DB_MISSING)

    payload = await request.body()
    if len(payload) > MAX_BODY_BYTES:
        raise ApiError(413, "Zdarzenie jest za duże.")
    try:
        event = billing.verified_stripe_event(payload, signature, billing.env("STRIPE_WEBHOOK_SECRET"))
    except Exception:
        raise ApiError(401, "Brak dostępu.") from None
    if event["type"] not in billing.HANDLED_EVENTS:
        return {"received": True}

    try:
        async with admin_client() as db:
            result = await billing.handle_stripe_event(
                event, billing.StripeSubscriptions(billing.stripe_client()), billing.SupabaseBillingStore(db)
            )
    except Exception:
        log.exception("Nie udało się zapisać planu ze zdarzenia Stripe")
        raise ApiError(500, "Nie udało się zapisać planu.") from None
    return {"received": True, "result": result}
