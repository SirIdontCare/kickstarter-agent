import { isAdminEmail } from "@/lib/admin";
import { BILLING_CHECK_FAILED, formatPrice, hasAccess, isBillingConfigured, readSubscription } from "@/lib/billing";
import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { stripeClient } from "@/lib/stripe";

// GET /api/billing: plan zalogowanej osoby (moduł płatności, docs/PLATNOSCI.md).
// Moduł wyłączony: { enabled: false }. Włączony: stan planu i cena pobrana ze Stripe.

export async function GET() {
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isBillingConfigured()) return Response.json({ enabled: false });

  let row;
  try {
    row = await readSubscription(auth.db, auth.userId);
  } catch (error) {
    console.error("Nie udało się wczytać planu:", error);
    return jsonError(503, BILLING_CHECK_FAILED);
  }

  // Cena prosto ze Stripe, żeby strona nie pokazywała innej kwoty niż płatność. Bez niej strona i tak działa.
  let price: string | null = null;
  try {
    price = formatPrice(await stripeClient().prices.retrieve(process.env.STRIPE_PRICE_ID!.trim()));
  } catch (error) {
    console.error("Nie udało się pobrać ceny ze Stripe:", error);
  }

  return Response.json({
    enabled: true,
    admin: isAdminEmail(auth.email),
    active: hasAccess(row),
    status: row?.status ?? null,
    currentPeriodEnd: row?.current_period_end ?? null,
    cancelAtPeriodEnd: row?.cancel_at_period_end ?? false,
    price,
  });
}
