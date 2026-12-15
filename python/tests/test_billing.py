"""Moduł płatności (Stripe) bez internetu i bez bazy: kto ma dostęp, co zapisuje webhook, podpis zdarzeń.

Odpowiednik web/tests/billing.test.ts, plus endpointy (bramka 402 w czacie, /api/billing/*).
"""

import hashlib
import hmac
import json
import time
from types import SimpleNamespace
from typing import Any

import pytest
import stripe

from app import billing
from app.routes import billing as billing_routes

ADA = "11111111-1111-4111-8111-111111111111"

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def billing_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """Włącza moduł płatności (udawane wartości, nic nie łączy się ze Stripe)."""
    monkeypatch.setenv("STRIPE_SECRET_KEY", "sk_test_x")
    monkeypatch.setenv("STRIPE_PRICE_ID", "price_x")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_test")
    monkeypatch.setenv("SITE_URL", "https://app.pl/")


@pytest.fixture(autouse=True)
def billing_off_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (*billing.BILLING_ENV, "SITE_URL"):
        monkeypatch.delenv(name, raising=False)


def subscription(**overrides: Any) -> dict[str, Any]:
    data = {
        "id": "sub_1",
        "object": "subscription",
        "customer": "cus_1",
        "status": "active",
        "metadata": {"user_id": ADA},
        "cancel_at_period_end": False,
        "cancel_at": None,
        "items": {"object": "list", "data": [{"current_period_end": 1_800_000_000, "price": {"id": "price_x"}}]},
    }
    data.update(overrides)
    return data


def row(**overrides: Any) -> dict[str, Any]:
    data = {
        "user_id": ADA,
        "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1",
        "status": "active",
        "price_id": "price_x",
        "current_period_end": "2027-01-15T10:00:00+00:00",
        "cancel_at_period_end": False,
    }
    data.update(overrides)
    return data


class MemoryStore:
    def __init__(self, current: dict[str, Any] | None = None) -> None:
        self.current = current
        self.saved: list[dict[str, Any]] = []

    async def get(self, _user_id: str) -> dict[str, Any] | None:
        return self.current

    async def save(self, new_row: dict[str, Any]) -> None:
        self.saved.append(new_row)
        self.current = new_row


class FakeSubscriptions:
    def __init__(self, **overrides: Any) -> None:
        self.overrides = overrides
        self.asked: list[str] = []

    async def retrieve(self, subscription_id: str) -> Any:
        self.asked.append(subscription_id)
        return stripe.Subscription.construct_from(subscription(id=subscription_id, **self.overrides), "sk_test_x")


def event(kind: str, obj: dict[str, Any]) -> dict[str, Any]:
    return {"id": "evt_1", "object": "event", "type": kind, "data": {"object": obj}}


def signed(payload: str, secret: str = "whsec_test") -> str:
    """Nagłówek Stripe-Signature policzony tak jak robi to Stripe (HMAC SHA-256 z „czas.treść”)."""
    timestamp = int(time.time())
    digest = hmac.new(secret.encode(), f"{timestamp}.{payload}".encode(), hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


# ---------- Logika ----------


def test_dostep_daja_tylko_active_trialing_i_past_due() -> None:
    for status in ("active", "trialing", "past_due"):
        assert billing.has_access({"status": status}), status
    for status in ("canceled", "unpaid", "incomplete", "incomplete_expired", "paused"):
        assert not billing.has_access({"status": status}), status
    assert not billing.has_access(None)


async def test_platnosci_wylaczone_kazdy_ma_dostep_bez_pytania_bazy() -> None:
    assert await billing.check_access(None, ADA, False) is None  # type: ignore[arg-type]


async def test_platnosci_wlaczone_bez_planu_402_z_planem_dostep(billing_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    found: dict[str, Any] = {"row": None}

    async def fake_read(_db: object, user_id: str) -> dict[str, Any] | None:
        assert user_id == ADA
        return found["row"]

    monkeypatch.setattr(billing, "read_subscription", fake_read)
    denied = await billing.check_access(object(), ADA, False)  # type: ignore[arg-type]
    assert denied and denied.status == 402 and denied.message == billing.PAYWALL_MESSAGE
    found["row"] = {"status": "canceled"}
    assert await billing.check_access(object(), ADA, False) is not None  # type: ignore[arg-type]
    found["row"] = {"status": "active"}
    assert await billing.check_access(object(), ADA, False) is None  # type: ignore[arg-type]
    found["row"] = None
    assert await billing.check_access(object(), ADA, True) is None  # administrator  # type: ignore[arg-type]


async def test_blad_bazy_przy_planie_to_503_a_nie_darmowy_dostep(billing_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken(_db: object, _user_id: str) -> None:
        raise RuntimeError("relation does not exist")

    monkeypatch.setattr(billing, "read_subscription", broken)
    denied = await billing.check_access(object(), ADA, False)  # type: ignore[arg-type]
    assert denied and denied.status == 503 and denied.message == billing.BILLING_CHECK_FAILED


def test_sesja_platnosci_ma_osobe_z_logowania_i_powrot_na_plan() -> None:
    params = billing.checkout_params(user_id=ADA, email="ada@example.com", customer_id=None, price_id="price_x", site="https://app.pl")
    assert params["mode"] == "subscription"
    assert params["line_items"] == [{"price": "price_x", "quantity": 1}]
    assert params["client_reference_id"] == ADA
    assert params["subscription_data"] == {"metadata": {"user_id": ADA}}
    assert params["customer_email"] == "ada@example.com" and "customer" not in params
    assert params["success_url"] == "https://app.pl/plan?platnosc=ok"
    assert params["cancel_url"] == "https://app.pl/plan?platnosc=anulowana"
    again = billing.checkout_params(user_id=ADA, email="ada@example.com", customer_id="cus_1", price_id="price_x", site="https://app.pl")
    assert again["customer"] == "cus_1" and "customer_email" not in again


def test_subskrypcja_ze_stripe_na_wiersz() -> None:
    # Prawdziwy obiekt biblioteki stripe: subscription.items to metoda słownika, a nie pozycje.
    sub = stripe.Subscription.construct_from(subscription(), "sk_test_x")
    assert billing.row_from_subscription(sub) == {
        "user_id": ADA,
        "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1",
        "status": "active",
        "price_id": "price_x",
        "current_period_end": "2027-01-15T08:00:00+00:00",
        "cancel_at_period_end": False,
    }
    assert billing.row_from_subscription(subscription(cancel_at=1_800_000_000))["cancel_at_period_end"] is True  # type: ignore[index]
    assert billing.row_from_subscription(subscription(metadata={}), ADA)["user_id"] == ADA  # type: ignore[index]
    assert billing.row_from_subscription(subscription(metadata={})) is None
    assert billing.row_from_subscription(subscription(metadata={"user_id": "' or 1=1"})) is None


def test_stara_zakonczona_subskrypcja_nie_nadpisuje_planu() -> None:
    current = row(stripe_subscription_id="sub_new")
    assert not billing.should_replace(current, row(stripe_subscription_id="sub_old", status="canceled"))
    assert billing.should_replace(current, row(stripe_subscription_id="sub_new", status="canceled"))
    assert billing.should_replace(row(status="canceled"), row(stripe_subscription_id="sub_2"))
    assert billing.should_replace(None, row())


async def test_webhook_pobiera_stan_ze_stripe_i_zapisuje_plan() -> None:
    source, store = FakeSubscriptions(), MemoryStore()
    done = await billing.handle_stripe_event(
        event("checkout.session.completed", {"mode": "subscription", "subscription": "sub_1", "client_reference_id": ADA}),
        source,
        store,
    )
    assert done == "zapisano" and source.asked == ["sub_1"] and store.saved[0]["status"] == "active"

    canceled = FakeSubscriptions(status="canceled")
    await billing.handle_stripe_event(event("customer.subscription.deleted", {"id": "sub_1", "status": "active"}), canceled, store)
    assert store.saved[1]["status"] == "canceled"


async def test_webhook_pomija_platnosc_jednorazowa_i_obca_subskrypcje() -> None:
    store = MemoryStore()
    assert await billing.handle_stripe_event(event("checkout.session.completed", {"mode": "payment"}), FakeSubscriptions(), store) == "pominieto"
    assert (
        await billing.handle_stripe_event(event("customer.subscription.updated", {"id": "sub_x"}), FakeSubscriptions(metadata={}), store)
        == "pominieto"
    )
    assert store.saved == []


def test_podpis_zdarzenia() -> None:
    payload = json.dumps(event("customer.subscription.updated", {"id": "sub_1"}))
    assert billing.verified_stripe_event(payload.encode(), signed(payload), "whsec_test")["type"] == "customer.subscription.updated"
    with pytest.raises(Exception):
        billing.verified_stripe_event(payload.replace("sub_1", "sub_2").encode(), signed(payload), "whsec_test")
    with pytest.raises(Exception):
        billing.verified_stripe_event(payload.encode(), signed(payload, "whsec_inny"), "whsec_test")


def test_cena_po_polsku() -> None:
    nbsp = " "
    assert billing.format_price({"unit_amount": 4900, "currency": "pln", "recurring": {"interval": "month", "interval_count": 1}}) == f"49,00{nbsp}zł / miesiąc"
    assert billing.format_price({"unit_amount": 1_299_900, "currency": "pln", "recurring": None}) == f"12{nbsp}999,00{nbsp}zł"
    assert billing.format_price({"unit_amount": 12000, "currency": "eur", "recurring": {"interval": "month", "interval_count": 3}}) == f"120,00{nbsp}€ co 3 mies."
    assert billing.format_price({"unit_amount": 1000, "currency": "jpy", "recurring": None}) == f"1000{nbsp}JPY"
    assert billing.format_price({"unit_amount": None, "currency": "pln"}) is None


# ---------- Endpointy ----------


def test_bez_planu_czat_odpowiada_402(api: SimpleNamespace, billing_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_plan(_db: object, _user_id: str) -> None:
        return None

    monkeypatch.setattr(billing, "read_subscription", no_plan)
    body = {"trigger": "submit-message", "id": "0b6f1c1e-4a1b-4c3d-9e8f-123456789abc", "messages": []}
    for path, payload in (("/api/chat", body), ("/api/summary", {"chatId": body["id"]}), ("/api/triage", {"text": "x"})):
        response = api.client.post(path, json=payload)
        assert response.status_code == 402, path
        assert response.json() == {"error": billing.PAYWALL_MESSAGE}

    # Administrator przechodzi przez bramkę planu (dalej już zwykłe sprawdzanie zapytania).
    monkeypatch.setenv("ADMIN_EMAILS", "ada@example.com")
    assert api.client.post("/api/chat", json=body).status_code == 400


def test_api_billing_wylaczone_i_wlaczone(api: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    assert api.client.get("/api/billing").json() == {"enabled": False}
    assert api.client.post("/api/billing/checkout").status_code == 404

    monkeypatch.setenv("STRIPE_SECRET_KEY", "sk_test_x")
    monkeypatch.setenv("STRIPE_PRICE_ID", "price_x")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_test")

    async def active(_db: object, _user_id: str) -> dict[str, Any]:
        return row(cancel_at_period_end=True)

    async def price(_price_id: str) -> dict[str, Any]:
        return {"unit_amount": 4900, "currency": "pln", "recurring": {"interval": "month", "interval_count": 1}}

    fake = SimpleNamespace(v1=SimpleNamespace(prices=SimpleNamespace(retrieve_async=price)))
    monkeypatch.setattr(billing, "read_subscription", active)
    monkeypatch.setattr(billing, "stripe_client", lambda: fake)
    assert api.client.get("/api/billing").json() == {
        "enabled": True,
        "admin": False,
        "active": True,
        "status": "active",
        "currentPeriodEnd": "2027-01-15T10:00:00+00:00",
        "cancelAtPeriodEnd": True,
        "price": "49,00 zł / miesiąc",
    }
    # Bez SITE_URL backend nie wie, dokąd Stripe ma odesłać po płatności.
    assert api.client.post("/api/billing/checkout").status_code == 500


def test_checkout_tworzy_sesje_z_osoba_z_logowania(api: SimpleNamespace, billing_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    created: list[dict[str, Any]] = []
    plan: dict[str, Any] = {"row": None}

    async def create(params: dict[str, Any]) -> Any:
        created.append(params)
        return SimpleNamespace(url="https://checkout.stripe.com/c/pay/cs_test_1")

    async def read(_db: object, _user_id: str) -> dict[str, Any] | None:
        return plan["row"]

    fake = SimpleNamespace(v1=SimpleNamespace(checkout=SimpleNamespace(sessions=SimpleNamespace(create_async=create))))
    monkeypatch.setattr(billing, "stripe_client", lambda: fake)
    monkeypatch.setattr(billing, "read_subscription", read)

    response = api.client.post("/api/billing/checkout", json={"user_id": "ktos-inny"})
    assert response.json() == {"url": "https://checkout.stripe.com/c/pay/cs_test_1"}
    assert created[0]["client_reference_id"] == "user-1"  # z tokenu, a nie z treści zapytania
    assert created[0]["success_url"] == "https://app.pl/plan?platnosc=ok"

    plan["row"] = row()
    assert api.client.post("/api/billing/checkout").status_code == 409
    assert len(created) == 1


def test_webhook_wymaga_podpisu_i_zapisuje_plan(api: SimpleNamespace, billing_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    store = MemoryStore()

    class FakeAdminClient:
        async def __aenter__(self) -> object:
            return object()

        async def __aexit__(self, *_exc: object) -> None:
            return None

    monkeypatch.setattr(billing_routes, "is_admin_db_configured", lambda: True)
    monkeypatch.setattr(billing_routes, "admin_client", FakeAdminClient)
    monkeypatch.setattr(billing, "SupabaseBillingStore", lambda _db: store)
    monkeypatch.setattr(billing, "StripeSubscriptions", lambda _client: FakeSubscriptions())
    monkeypatch.setattr(billing, "stripe_client", lambda: object())

    payload = json.dumps(event("checkout.session.completed", {"mode": "subscription", "subscription": "sub_1"}))
    assert api.client.post("/api/billing/webhook", content=payload).status_code == 401
    bad = api.client.post("/api/billing/webhook", content=payload, headers={"stripe-signature": signed(payload, "whsec_zly")})
    assert bad.status_code == 401
    assert store.saved == []

    good = api.client.post("/api/billing/webhook", content=payload, headers={"stripe-signature": signed(payload)})
    assert good.json() == {"received": True, "result": "zapisano"}
    assert store.saved[0]["user_id"] == ADA and store.saved[0]["status"] == "active"
