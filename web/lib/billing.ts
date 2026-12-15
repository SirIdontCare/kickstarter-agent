import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

// ============================================================
// MODUŁ PŁATNOŚCI (opcjonalny): abonament za aplikację przez Stripe.
// Włącza się sam, gdy ustawione są trzy zmienne: STRIPE_SECRET_KEY, STRIPE_PRICE_ID
// i STRIPE_WEBHOOK_SECRET. Bez nich aplikacja działa jak dotąd: za darmo dla każdej zalogowanej osoby.
//
// Jak to działa (instrukcja krok po kroku: docs/PLATNOSCI.md):
//  1. Osoba klika „Wykup dostęp” na stronie /plan. POST /api/billing/checkout tworzy sesję
//     Stripe Checkout i odsyła adres strony płatności. Kartę wpisuje się u Stripe, nie u nas.
//  2. Po płatności Stripe wysyła zdarzenie na POST /api/billing/webhook. Sprawdzamy podpis
//     (STRIPE_WEBHOOK_SECRET), pobieramy ze Stripe aktualny stan subskrypcji i zapisujemy go
//     w tabeli subscriptions kluczem secret.
//  3. Przed każdym wywołaniem modelu w imieniu osoby (limitBlock w lib/guards.ts) sprawdzamy,
//     czy ma aktywny plan. Administrator (ADMIN_EMAILS) ma dostęp zawsze.
// O tym, kto zapłacił, decyduje wyłącznie zdarzenie podpisane przez Stripe. Powrót przeglądarki
// na /plan?platnosc=ok niczego nie włącza.
// ============================================================

export const BILLING_ENV = ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_WEBHOOK_SECRET"] as const;

/** Czy moduł płatności jest włączony (są wszystkie trzy zmienne; wartości nie czytamy). */
export function isBillingConfigured(): boolean {
  return BILLING_ENV.every((name) => Boolean(process.env[name]?.trim()));
}

export const BILLING_OFF = "Płatności są wyłączone w tej aplikacji.";
export const PAYWALL_MESSAGE = "Ta funkcja wymaga aktywnego planu. Wykup go w zakładce „Plan” w menu.";
export const BILLING_CHECK_FAILED =
  "Nie udało się sprawdzić planu. Czy w Supabase uruchomiono plik supabase/schema.sql?";

/**
 * Stany subskrypcji Stripe, które dają dostęp. past_due = karta nie przeszła przy odnowieniu
 * i Stripe ponawia próby; gdy się nie uda, subskrypcja przejdzie w canceled albo unpaid.
 */
export const ACCESS_STATUSES = ["active", "trialing", "past_due"];

/** Wiersz tabeli subscriptions (jeden na osobę). */
export type SubscriptionRow = {
  user_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string;
  status: string;
  price_id: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
};

export function hasAccess(row: Pick<SubscriptionRow, "status"> | null | undefined): boolean {
  return Boolean(row && ACCESS_STATUSES.includes(row.status));
}

/** Plan zalogowanej osoby. Klient osoby (RLS) widzi tylko jej wiersz; klient z kluczem secret szuka po userId. */
export async function readSubscription(db: SupabaseClient, userId: string): Promise<SubscriptionRow | null> {
  const { data, error } = await db
    .from("subscriptions")
    .select("user_id, stripe_customer_id, stripe_subscription_id, status, price_id, current_period_end, cancel_at_period_end")
    .eq("user_id", userId)
    .maybeSingle<SubscriptionRow>();
  if (error) throw new Error(error.message);
  return data;
}

export type AccessVerdict = { ok: true } | { ok: false; status: 402 | 503; message: string };

/** Bramka przed wywołaniem modelu: czy ta osoba może korzystać z płatnych funkcji. */
export async function checkAccess(db: SupabaseClient, userId: string, isAdmin: boolean): Promise<AccessVerdict> {
  if (!isBillingConfigured() || isAdmin) return { ok: true };
  try {
    return hasAccess(await readSubscription(db, userId)) ? { ok: true } : { ok: false, status: 402, message: PAYWALL_MESSAGE };
  } catch (error) {
    console.error("Nie udało się sprawdzić planu:", error);
    return { ok: false, status: 503, message: BILLING_CHECK_FAILED };
  }
}

// ---------- Stripe Checkout ----------

export type CheckoutInput = { userId: string; email: string; customerId: string | null; priceId: string; site: string };

/**
 * Parametry sesji płatności. Identyfikator osoby wpisujemy w metadane subskrypcji: wróci do nas
 * w zdarzeniu podpisanym przez Stripe. Bierzemy go z sesji logowania, nigdy z treści zapytania.
 */
export function checkoutParams(input: CheckoutInput): Stripe.Checkout.SessionCreateParams {
  return {
    mode: "subscription",
    line_items: [{ price: input.priceId, quantity: 1 }],
    success_url: `${input.site}/plan?platnosc=ok`,
    cancel_url: `${input.site}/plan?platnosc=anulowana`,
    client_reference_id: input.userId,
    ...(input.customerId ? { customer: input.customerId } : input.email ? { customer_email: input.email } : {}),
    metadata: { user_id: input.userId },
    subscription_data: { metadata: { user_id: input.userId } },
    locale: "pl",
  };
}

// ---------- Zdarzenia ze Stripe (webhook) ----------

export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
];

/**
 * Zdarzenie ze Stripe po sprawdzeniu podpisu (nagłówek Stripe-Signature, sekret STRIPE_WEBHOOK_SECRET).
 * Podpis liczy się z surowej treści zapytania, dlatego przekazujemy tekst, a nie JSON.
 * Zły podpis albo zbyt stare zdarzenie (ponad 5 minut, ochrona przed powtórką) = wyjątek.
 */
export function verifiedStripeEvent(stripe: Pick<Stripe, "webhooks">, payload: string, signature: string, secret: string): Stripe.Event {
  return stripe.webhooks.constructEvent(payload, signature, secret);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Subskrypcja ze Stripe → wiersz tabeli. null, gdy nie wiadomo, czyja jest (nie powstała w tej aplikacji). */
export function rowFromSubscription(subscription: Stripe.Subscription, fallbackUserId?: string | null): SubscriptionRow | null {
  const userId = subscription.metadata?.user_id || fallbackUserId || "";
  const customer = typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id;
  if (!UUID.test(userId) || !customer) return null;
  // Od 2025 roku Stripe podaje koniec okresu przy pozycji subskrypcji, a nie przy samej subskrypcji.
  const item = subscription.items?.data?.[0];
  const periodEnd = item?.current_period_end;
  return {
    user_id: userId,
    stripe_customer_id: customer,
    stripe_subscription_id: subscription.id,
    status: subscription.status,
    price_id: item?.price?.id ?? null,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    // Rezygnacja w panelu Stripe ustawia cancel_at_period_end albo datę cancel_at.
    cancel_at_period_end: Boolean(subscription.cancel_at_period_end || subscription.cancel_at),
  };
}

/**
 * Czy zapisać nowy stan. Ta sama subskrypcja: zawsze. Inna subskrypcja tej samej osoby
 * (np. stara, właśnie zakończona): nie nadpisujemy nią działającego planu.
 */
export function shouldReplace(existing: SubscriptionRow | null, incoming: SubscriptionRow): boolean {
  if (!existing || existing.stripe_subscription_id === incoming.stripe_subscription_id) return true;
  return hasAccess(incoming) || !hasAccess(existing);
}

export type BillingStore = {
  get(userId: string): Promise<SubscriptionRow | null>;
  save(row: SubscriptionRow): Promise<void>;
};

export type SubscriptionSource = { retrieve(id: string): Promise<Stripe.Subscription> };

/**
 * Obsługa zdarzenia (podpis jest już sprawdzony). Stan subskrypcji zawsze pobieramy ze Stripe od nowa:
 * zdarzenia mogą przyjść w innej kolejności, niż powstały, i mogą przyjść dwa razy.
 */
export async function handleStripeEvent(
  event: Stripe.Event,
  subscriptions: SubscriptionSource,
  store: BillingStore,
): Promise<"zapisano" | "pominieto"> {
  let subscriptionId: string | null = null;
  let fallbackUserId: string | null = null;
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.mode !== "subscription") return "pominieto";
    subscriptionId = typeof session.subscription === "string" ? session.subscription : (session.subscription?.id ?? null);
    fallbackUserId = session.client_reference_id;
  } else if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    subscriptionId = event.data.object.id;
  }
  if (!subscriptionId) return "pominieto";

  const row = rowFromSubscription(await subscriptions.retrieve(subscriptionId), fallbackUserId);
  if (!row) return "pominieto";
  if (!shouldReplace(await store.get(row.user_id), row)) return "pominieto";
  await store.save(row);
  return "zapisano";
}

/** Zapis planów w Supabase. Tylko z kluczem secret (lib/supabase-admin.ts): osoba nie może sama wpisać sobie planu. */
export function supabaseBillingStore(adminDb: SupabaseClient): BillingStore {
  return {
    get: (userId) => readSubscription(adminDb, userId),
    async save(row) {
      const { error } = await adminDb
        .from("subscriptions")
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error) throw new Error(error.message);
    },
  };
}

// ---------- Cena na stronie /plan ----------

const INTERVALS: Record<string, [one: string, many: string]> = {
  day: ["dzień", "dni"],
  week: ["tydzień", "tyg."],
  month: ["miesiąc", "mies."],
  year: ["rok", "lat"],
};

/** Cena ze Stripe po polsku, np. „49,00 zł / miesiąc”. null, gdy cena nie ma stałej kwoty. */
export function formatPrice(price: Pick<Stripe.Price, "unit_amount" | "currency" | "recurring">): string | null {
  if (price.unit_amount == null || !price.currency) return null;
  const currency = price.currency.toUpperCase();
  const format = new Intl.NumberFormat("pl-PL", { style: "currency", currency });
  // Kwoty w Stripe są w najmniejszych jednostkach (grosze, centy). Jeny i podobne nie mają części ułamkowej.
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const amount = format.format(price.unit_amount / 10 ** digits);
  const recurring = price.recurring;
  if (!recurring) return amount;
  const [one, many] = INTERVALS[recurring.interval] ?? [recurring.interval, recurring.interval];
  return recurring.interval_count > 1 ? `${amount} co ${recurring.interval_count} ${many}` : `${amount} / ${one}`;
}
