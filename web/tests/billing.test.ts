import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import {
  BILLING_CHECK_FAILED,
  PAYWALL_MESSAGE,
  checkAccess,
  checkoutParams,
  formatPrice,
  handleStripeEvent,
  hasAccess,
  rowFromSubscription,
  shouldReplace,
  verifiedStripeEvent,
  type BillingStore,
  type SubscriptionRow,
} from "@/lib/billing";

// Moduł płatności (Stripe) bez internetu i bez bazy: kto ma dostęp, co zapisuje webhook, podpis zdarzeń.

const ADA = "11111111-1111-4111-8111-111111111111";

/** Włącza moduł płatności na czas jednego testu (udawane wartości, nic nie łączy się ze Stripe). */
async function withBilling(run: () => Promise<void> | void) {
  const saved = { ...process.env };
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_PRICE_ID: "price_x", STRIPE_WEBHOOK_SECRET: "whsec_x" });
  try {
    await run();
  } finally {
    for (const name of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_WEBHOOK_SECRET"]) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

/** Klient bazy, który na pytanie o plan odsyła podany wiersz (albo błąd) i zapisuje, o co pytano. */
function fakeDb(result: { data?: Partial<SubscriptionRow> | null; error?: string }) {
  const asked: unknown[] = [];
  const query = {
    select: () => query,
    eq: (column: string, value: string) => {
      asked.push([column, value]);
      return query;
    },
    maybeSingle: async () => ({ data: result.data ?? null, error: result.error ? { message: result.error } : null }),
  };
  const db = {
    from: (table: string) => {
      asked.push(table);
      return query;
    },
  } as unknown as SupabaseClient;
  return { db, asked };
}

function row(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    user_id: ADA,
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_1",
    status: "active",
    price_id: "price_x",
    current_period_end: "2027-01-15T10:00:00.000Z",
    cancel_at_period_end: false,
    ...overrides,
  };
}

function subscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    metadata: { user_id: ADA },
    cancel_at_period_end: false,
    cancel_at: null,
    items: { data: [{ current_period_end: 1_800_000_000, price: { id: "price_x" } }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

function memoryStore(initial: SubscriptionRow | null = null): BillingStore & { saved: SubscriptionRow[] } {
  let current = initial;
  const saved: SubscriptionRow[] = [];
  return {
    saved,
    get: async () => current,
    save: async (next) => {
      saved.push(next);
      current = next;
    },
  };
}

function event(type: string, object: Record<string, unknown>): Stripe.Event {
  return { id: "evt_1", object: "event", type, data: { object } } as unknown as Stripe.Event;
}

test("dostęp dają tylko stany active, trialing i past_due", () => {
  for (const status of ["active", "trialing", "past_due"]) assert.equal(hasAccess({ status }), true, status);
  for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) {
    assert.equal(hasAccess({ status }), false, status);
  }
  assert.equal(hasAccess(null), false);
});

test("płatności wyłączone: każdy zalogowany ma dostęp, baza nie jest pytana", async () => {
  const { db, asked } = fakeDb({ error: "nie powinno tu dojść" });
  assert.deepEqual(await checkAccess(db, ADA, false), { ok: true });
  assert.deepEqual(asked, []);
});

test("płatności włączone: bez planu 402, z planem dostęp, administrator zawsze", async () => {
  await withBilling(async () => {
    assert.deepEqual(await checkAccess(fakeDb({ data: null }).db, ADA, false), {
      ok: false,
      status: 402,
      message: PAYWALL_MESSAGE,
    });
    assert.equal((await checkAccess(fakeDb({ data: { status: "canceled" } }).db, ADA, false)).ok, false);
    const active = fakeDb({ data: { status: "active" } });
    assert.deepEqual(await checkAccess(active.db, ADA, false), { ok: true });
    assert.deepEqual(active.asked, ["subscriptions", ["user_id", ADA]]);
    const admin = fakeDb({ error: "nie powinno tu dojść" });
    assert.deepEqual(await checkAccess(admin.db, ADA, true), { ok: true });
    assert.deepEqual(admin.asked, []);
  });
});

test("błąd bazy przy sprawdzaniu planu: 503, a nie darmowy dostęp", async () => {
  await withBilling(async () => {
    const original = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await checkAccess(fakeDb({ error: "relation does not exist" }).db, ADA, false), {
        ok: false,
        status: 503,
        message: BILLING_CHECK_FAILED,
      });
    } finally {
      console.error = original;
    }
  });
});

test("sesja płatności: identyfikator osoby z logowania w metadanych subskrypcji, powrót na /plan", () => {
  const params = checkoutParams({ userId: ADA, email: "ada@example.com", customerId: null, priceId: "price_x", site: "https://app.pl" });
  assert.equal(params.mode, "subscription");
  assert.deepEqual(params.line_items, [{ price: "price_x", quantity: 1 }]);
  assert.equal(params.client_reference_id, ADA);
  assert.deepEqual(params.subscription_data?.metadata, { user_id: ADA });
  assert.equal(params.customer_email, "ada@example.com");
  assert.equal(params.customer, undefined);
  assert.equal(params.success_url, "https://app.pl/plan?platnosc=ok");
  assert.equal(params.cancel_url, "https://app.pl/plan?platnosc=anulowana");

  // Osoba, która już płaciła, wraca jako ten sam klient Stripe (jedna historia faktur).
  const again = checkoutParams({ userId: ADA, email: "ada@example.com", customerId: "cus_1", priceId: "price_x", site: "https://app.pl" });
  assert.equal(again.customer, "cus_1");
  assert.equal(again.customer_email, undefined);
});

test("subskrypcja ze Stripe → wiersz: koniec okresu z pozycji, osoba z metadanych", () => {
  assert.deepEqual(rowFromSubscription(subscription()), {
    user_id: ADA,
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_1",
    status: "active",
    price_id: "price_x",
    current_period_end: new Date(1_800_000_000 * 1000).toISOString(),
    cancel_at_period_end: false,
  });
  assert.equal(rowFromSubscription(subscription({ cancel_at: 1_800_000_000 }))?.cancel_at_period_end, true);
  // Bez metadanych osoba z sesji płatności; subskrypcja spoza aplikacji (bez osoby) jest pomijana.
  assert.equal(rowFromSubscription(subscription({ metadata: {} }), ADA)?.user_id, ADA);
  assert.equal(rowFromSubscription(subscription({ metadata: {} })), null);
  assert.equal(rowFromSubscription(subscription({ metadata: { user_id: "' or 1=1" } })), null);
});

test("stara, zakończona subskrypcja nie nadpisuje działającego planu", () => {
  const current = row({ stripe_subscription_id: "sub_new", status: "active" });
  assert.equal(shouldReplace(current, row({ stripe_subscription_id: "sub_old", status: "canceled" })), false);
  assert.equal(shouldReplace(current, row({ stripe_subscription_id: "sub_new", status: "canceled" })), true);
  assert.equal(shouldReplace(row({ status: "canceled" }), row({ stripe_subscription_id: "sub_2", status: "active" })), true);
  assert.equal(shouldReplace(null, row()), true);
});

test("webhook: po płatności pobiera aktualny stan subskrypcji ze Stripe i zapisuje plan", async () => {
  const asked: string[] = [];
  const subscriptions = {
    retrieve: async (id: string) => {
      asked.push(id);
      return subscription({ id });
    },
  };
  const store = memoryStore();
  const result = await handleStripeEvent(
    event("checkout.session.completed", { mode: "subscription", subscription: "sub_1", client_reference_id: ADA }),
    subscriptions,
    store,
  );
  assert.equal(result, "zapisano");
  assert.deepEqual(asked, ["sub_1"]);
  assert.equal(store.saved[0].status, "active");

  // Rezygnacja: zdarzenie mówi tylko, której subskrypcji dotyczy; stan i tak pobieramy ze Stripe.
  subscriptions.retrieve = async (id: string) => subscription({ id, status: "canceled" });
  await handleStripeEvent(event("customer.subscription.deleted", { id: "sub_1", status: "active" }), subscriptions, store);
  assert.equal(store.saved[1].status, "canceled");
});

test("webhook: płatność jednorazowa i subskrypcja bez osoby są pomijane", async () => {
  const subscriptions = { retrieve: async () => subscription({ metadata: {} }) };
  const store = memoryStore();
  assert.equal(await handleStripeEvent(event("checkout.session.completed", { mode: "payment" }), subscriptions, store), "pominieto");
  assert.equal(await handleStripeEvent(event("customer.subscription.updated", { id: "sub_x" }), subscriptions, store), "pominieto");
  assert.deepEqual(store.saved, []);
});

test("podpis zdarzenia: poprawny przechodzi, podmieniona treść albo zły sekret nie", () => {
  const stripe = new Stripe("sk_test_x");
  const secret = "whsec_test_secret";
  const payload = JSON.stringify({ id: "evt_1", object: "event", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal(verifiedStripeEvent(stripe, payload, signature, secret).type, "customer.subscription.updated");
  assert.throws(() => verifiedStripeEvent(stripe, payload.replace("sub_1", "sub_2"), signature, secret));
  assert.throws(() => verifiedStripeEvent(stripe, payload, signature, "whsec_inny"));
  assert.throws(() => verifiedStripeEvent(stripe, payload, "t=1,v1=abc", secret));
});

test("cena po polsku: kwota w groszach, okres rozliczenia", () => {
  assert.match(formatPrice({ unit_amount: 4900, currency: "pln", recurring: { interval: "month", interval_count: 1 } } as Stripe.Price) ?? "", /^49,00\szł \/ miesiąc$/);
  assert.match(formatPrice({ unit_amount: 39900, currency: "pln", recurring: { interval: "year", interval_count: 1 } } as Stripe.Price) ?? "", /399,00\szł \/ rok$/);
  assert.match(formatPrice({ unit_amount: 12000, currency: "pln", recurring: { interval: "month", interval_count: 3 } } as Stripe.Price) ?? "", /120,00\szł co 3 mies\.$/);
  assert.equal(formatPrice({ unit_amount: null, currency: "pln", recurring: null } as Stripe.Price), null);
  // Waluta bez części ułamkowej: 1000 jenów to 1000, a nie 10,00.
  assert.ok(!formatPrice({ unit_amount: 1000, currency: "jpy", recurring: null } as Stripe.Price)?.includes(","));
});
