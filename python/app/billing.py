"""MODUŁ PŁATNOŚCI (opcjonalny): abonament za aplikację przez Stripe. Odpowiednik web/lib/billing.ts.

Włącza się sam, gdy ustawione są trzy zmienne: STRIPE_SECRET_KEY, STRIPE_PRICE_ID i STRIPE_WEBHOOK_SECRET.
Bez nich aplikacja działa jak dotąd: za darmo dla każdej zalogowanej osoby.

Jak to działa (instrukcja krok po kroku: docs/PLATNOSCI.md):
  1. Osoba klika „Wykup dostęp” na stronie /plan. POST /api/billing/checkout tworzy sesję
     Stripe Checkout i odsyła adres strony płatności. Kartę wpisuje się u Stripe, nie u nas.
  2. Po płatności Stripe wysyła zdarzenie na POST /api/billing/webhook. Sprawdzamy podpis
     (STRIPE_WEBHOOK_SECRET), pobieramy ze Stripe aktualny stan subskrypcji i zapisujemy go
     w tabeli subscriptions kluczem secret.
  3. Endpointy, które wołają model w imieniu osoby, mają bramkę PaidAccess: bez aktywnego planu 402.
     Administrator (ADMIN_EMAILS) ma dostęp zawsze.
O tym, kto zapłacił, decyduje wyłącznie zdarzenie podpisane przez Stripe. Powrót przeglądarki
na /plan?platnosc=ok niczego nie włącza.
"""

import logging
import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Protocol

import stripe
from fastapi import Depends
from postgrest import AsyncPostgrestClient

from .admin import is_admin_email
from .auth import User, UserDb
from .errors import ApiError

log = logging.getLogger("agent")

BILLING_ENV = ("STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_WEBHOOK_SECRET")

BILLING_OFF = "Płatności są wyłączone w tej aplikacji."
PAYWALL_MESSAGE = "Ta funkcja wymaga aktywnego planu. Wykup go w zakładce „Plan” w menu."
BILLING_CHECK_FAILED = "Nie udało się sprawdzić planu. Czy w Supabase uruchomiono plik supabase/schema.sql?"

# Stany subskrypcji Stripe, które dają dostęp. past_due = karta nie przeszła przy odnowieniu
# i Stripe ponawia próby; gdy się nie uda, subskrypcja przejdzie w canceled albo unpaid.
ACCESS_STATUSES = ("active", "trialing", "past_due")

HANDLED_EVENTS = (
    "checkout.session.completed",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
)

COLUMNS = "user_id, stripe_customer_id, stripe_subscription_id, status, price_id, current_period_end, cancel_at_period_end"


def env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def is_billing_configured() -> bool:
    """Czy moduł płatności jest włączony (są wszystkie trzy zmienne; wartości nie czytamy)."""
    return all(env(name) for name in BILLING_ENV)


def has_access(row: dict[str, Any] | None) -> bool:
    return bool(row) and row.get("status") in ACCESS_STATUSES


async def read_subscription(db: AsyncPostgrestClient, user_id: str) -> dict[str, Any] | None:
    """Plan osoby. Klient osoby (RLS) widzi tylko jej wiersz; klient z kluczem secret szuka po user_id."""
    result = await db.from_("subscriptions").select(COLUMNS).eq("user_id", user_id).limit(1).execute()
    return result.data[0] if result.data else None


@dataclass
class AccessDenied:
    status: Literal[402, 503]
    message: str


async def check_access(db: AsyncPostgrestClient, user_id: str, is_admin: bool) -> AccessDenied | None:
    """Bramka przed wywołaniem modelu. None = wolno."""
    if not is_billing_configured() or is_admin:
        return None
    try:
        row = await read_subscription(db, user_id)
    except Exception:
        log.exception("Nie udało się sprawdzić planu")
        return AccessDenied(503, BILLING_CHECK_FAILED)
    return None if has_access(row) else AccessDenied(402, PAYWALL_MESSAGE)


async def require_paid_access(user: User, db: UserDb) -> None:
    """Zależność endpointu: 402 bez aktywnego planu (tylko gdy płatności są włączone)."""
    denied = await check_access(db, user.id, is_admin_email(user.email))
    if denied:
        raise ApiError(denied.status, denied.message)


# Gotowa bramka do endpointów, które wołają model w imieniu osoby (czat, podsumowanie, misje, triage).
PaidAccess = Annotated[None, Depends(require_paid_access)]


# ---------- Stripe Checkout ----------


def checkout_params(*, user_id: str, email: str, customer_id: str | None, price_id: str, site: str) -> dict[str, Any]:
    """Parametry sesji płatności. Identyfikator osoby wpisujemy w metadane subskrypcji: wróci do nas
    w zdarzeniu podpisanym przez Stripe. Bierzemy go z sesji logowania, nigdy z treści zapytania."""
    params: dict[str, Any] = {
        "mode": "subscription",
        "line_items": [{"price": price_id, "quantity": 1}],
        "success_url": f"{site}/plan?platnosc=ok",
        "cancel_url": f"{site}/plan?platnosc=anulowana",
        "client_reference_id": user_id,
        "metadata": {"user_id": user_id},
        "subscription_data": {"metadata": {"user_id": user_id}},
        "locale": "pl",
    }
    if customer_id:
        params["customer"] = customer_id
    elif email:
        params["customer_email"] = email
    return params


def site_url() -> str | None:
    """Adres aplikacji (SITE_URL, ten sam co NEXT_PUBLIC_SITE_URL we frontendzie), bez ukośnika na końcu."""
    url = env("SITE_URL").rstrip("/")
    return url if re.match(r"^https?://", url) else None


SITE_URL_MISSING = "Brak SITE_URL w konfiguracji backendu (adres aplikacji, na który wraca płatność)."


def stripe_client() -> stripe.StripeClient:
    """Klient Stripe z kluczem STRIPE_SECRET_KEY (tylko backend). Do nauki: klucz testowy sk_test_."""
    key = env("STRIPE_SECRET_KEY")
    if not key:
        raise RuntimeError("Brakuje STRIPE_SECRET_KEY w konfiguracji backendu.")
    return stripe.StripeClient(key, http_client=stripe.HTTPXClient())


# ---------- Zdarzenia ze Stripe (webhook) ----------


def verified_stripe_event(payload: bytes, signature: str, secret: str) -> Any:
    """Zdarzenie po sprawdzeniu podpisu (nagłówek Stripe-Signature). Podpis liczy się z surowej treści,
    dlatego przekazujemy bajty, a nie JSON. Zły podpis albo zdarzenie starsze niż 5 minut = wyjątek."""
    return stripe.Webhook.construct_event(payload, signature, secret)


_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


def _get(obj: Any, key: str) -> Any:
    """Pole obiektu Stripe albo zwykłego słownika (w testach). Uwaga: subscription.items to metoda słownika,
    dlatego zawsze czytamy przez nawias: obj["items"]."""
    try:
        return obj[key]
    except (KeyError, TypeError, IndexError):
        return None


def row_from_subscription(subscription: Any, fallback_user_id: str | None = None) -> dict[str, Any] | None:
    """Subskrypcja ze Stripe → wiersz tabeli. None, gdy nie wiadomo, czyja jest (nie powstała w tej aplikacji)."""
    metadata = _get(subscription, "metadata") or {}
    user_id = _get(metadata, "user_id") or fallback_user_id or ""
    customer = _get(subscription, "customer")
    customer_id = customer if isinstance(customer, str) else _get(customer, "id")
    if not _UUID.match(user_id) or not customer_id:
        return None
    # Od 2025 roku Stripe podaje koniec okresu przy pozycji subskrypcji, a nie przy samej subskrypcji.
    items = _get(_get(subscription, "items"), "data") or []
    item = items[0] if items else None
    period_end = _get(item, "current_period_end")
    return {
        "user_id": user_id,
        "stripe_customer_id": customer_id,
        "stripe_subscription_id": _get(subscription, "id"),
        "status": _get(subscription, "status"),
        "price_id": _get(_get(item, "price"), "id"),
        "current_period_end": datetime.fromtimestamp(period_end, timezone.utc).isoformat() if period_end else None,
        # Rezygnacja w panelu Stripe ustawia cancel_at_period_end albo datę cancel_at.
        "cancel_at_period_end": bool(_get(subscription, "cancel_at_period_end") or _get(subscription, "cancel_at")),
    }


def should_replace(existing: dict[str, Any] | None, incoming: dict[str, Any]) -> bool:
    """Ta sama subskrypcja: zawsze. Inna subskrypcja tej samej osoby (np. stara, właśnie zakończona):
    nie nadpisujemy nią działającego planu."""
    if not existing or existing.get("stripe_subscription_id") == incoming["stripe_subscription_id"]:
        return True
    return has_access(incoming) or not has_access(existing)


class BillingStore(Protocol):
    async def get(self, user_id: str) -> dict[str, Any] | None: ...
    async def save(self, row: dict[str, Any]) -> None: ...


class SubscriptionSource(Protocol):
    async def retrieve(self, subscription_id: str) -> Any: ...


async def handle_stripe_event(event: Any, subscriptions: SubscriptionSource, store: BillingStore) -> str:
    """Obsługa zdarzenia (podpis jest już sprawdzony). Stan subskrypcji zawsze pobieramy ze Stripe od nowa:
    zdarzenia mogą przyjść w innej kolejności, niż powstały, i mogą przyjść dwa razy."""
    kind = _get(event, "type")
    obj = _get(_get(event, "data"), "object")
    subscription_id: str | None = None
    fallback_user_id: str | None = None
    if kind == "checkout.session.completed":
        if _get(obj, "mode") != "subscription":
            return "pominieto"
        sub = _get(obj, "subscription")
        subscription_id = sub if isinstance(sub, str) else _get(sub, "id")
        fallback_user_id = _get(obj, "client_reference_id")
    elif kind in HANDLED_EVENTS:
        subscription_id = _get(obj, "id")
    if not subscription_id:
        return "pominieto"

    row = row_from_subscription(await subscriptions.retrieve(subscription_id), fallback_user_id)
    if row is None:
        return "pominieto"
    if not should_replace(await store.get(row["user_id"]), row):
        return "pominieto"
    await store.save(row)
    return "zapisano"


class StripeSubscriptions:
    """Pobieranie subskrypcji ze Stripe (asynchronicznie)."""

    def __init__(self, client: stripe.StripeClient) -> None:
        self.client = client

    async def retrieve(self, subscription_id: str) -> Any:
        return await self.client.v1.subscriptions.retrieve_async(subscription_id)


class SupabaseBillingStore:
    """Zapis planów w Supabase. Tylko z kluczem secret (admin_db.py): osoba nie może sama wpisać sobie planu."""

    def __init__(self, admin_db: AsyncPostgrestClient) -> None:
        self.db = admin_db

    async def get(self, user_id: str) -> dict[str, Any] | None:
        return await read_subscription(self.db, user_id)

    async def save(self, row: dict[str, Any]) -> None:
        await self.db.from_("subscriptions").upsert(
            {**row, "updated_at": datetime.now(timezone.utc).isoformat()}, on_conflict="user_id"
        ).execute()


# ---------- Cena na stronie /plan ----------

_INTERVALS = {"day": ("dzień", "dni"), "week": ("tydzień", "tyg."), "month": ("miesiąc", "mies."), "year": ("rok", "lat")}
_SYMBOLS = {"PLN": "zł", "EUR": "€"}
# Waluty bez części ułamkowej (lista Stripe): kwota jest w całych jednostkach.
_ZERO_DECIMAL = {"BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"}
_NBSP = " "


def _polish_amount(value: float, decimals: int) -> str:
    whole, _, fraction = f"{value:.{decimals}f}".partition(".")
    if len(whole) > 4:  # po polsku tysiące oddzielamy od 10 000 w górę
        groups = []
        while whole:
            groups.insert(0, whole[-3:])
            whole = whole[:-3]
        whole = _NBSP.join(groups)
    return f"{whole},{fraction}" if fraction else whole


def format_price(price: Any) -> str | None:
    """Cena ze Stripe po polsku, np. „49,00 zł / miesiąc”. None, gdy cena nie ma stałej kwoty."""
    amount = _get(price, "unit_amount")
    currency = str(_get(price, "currency") or "").upper()
    if amount is None or not currency:
        return None
    decimals = 0 if currency in _ZERO_DECIMAL else 2
    text = f"{_polish_amount(amount / 10**decimals, decimals)}{_NBSP}{_SYMBOLS.get(currency, currency)}"
    recurring = _get(price, "recurring")
    if not recurring:
        return text
    interval = _get(recurring, "interval")
    count = _get(recurring, "interval_count") or 1
    one, many = _INTERVALS.get(interval, (interval, interval))
    return f"{text} co {count} {many}" if count > 1 else f"{text} / {one}"
