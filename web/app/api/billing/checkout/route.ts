import { BILLING_CHECK_FAILED, BILLING_OFF, checkoutParams, hasAccess, isBillingConfigured, readSubscription } from "@/lib/billing";
import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { SITE_URL_MISSING, siteUrl, stripeClient } from "@/lib/stripe";

// POST /api/billing/checkout: adres strony płatności Stripe dla zalogowanej osoby → { url }.
// Plan włącza dopiero zdarzenie ze Stripe (POST /api/billing/webhook), nie ten endpoint.

export async function POST() {
  const { auth, response } = await requireUser();
  if (response) return response;
  if (!isBillingConfigured()) return jsonError(404, BILLING_OFF);
  const site = siteUrl();
  if (!site) return jsonError(500, SITE_URL_MISSING);

  let row;
  try {
    row = await readSubscription(auth.db, auth.userId);
  } catch (error) {
    console.error("Nie udało się wczytać planu:", error);
    return jsonError(503, BILLING_CHECK_FAILED);
  }
  if (hasAccess(row)) return jsonError(409, "Masz już aktywny plan. Zmienisz go przyciskiem „Zarządzaj planem”.");

  try {
    const session = await stripeClient().checkout.sessions.create(
      checkoutParams({
        userId: auth.userId,
        email: auth.email,
        customerId: row?.stripe_customer_id ?? null,
        priceId: process.env.STRIPE_PRICE_ID!.trim(),
        site,
      }),
    );
    if (!session.url) throw new Error("Stripe nie zwrócił adresu płatności.");
    return Response.json({ url: session.url });
  } catch (error) {
    console.error("Nie udało się utworzyć płatności:", error);
    return jsonError(502, "Nie udało się otworzyć płatności. Spróbuj ponownie.");
  }
}
