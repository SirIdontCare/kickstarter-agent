import { BILLING_CHECK_FAILED, BILLING_OFF, isBillingConfigured, readSubscription } from "@/lib/billing";
import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { SITE_URL_MISSING, siteUrl, stripeClient } from "@/lib/stripe";

// POST /api/billing/portal: adres panelu Stripe, w którym osoba zmienia kartę, pobiera faktury
// albo rezygnuje z planu → { url }. Panel trzeba raz włączyć w Stripe (docs/PLATNOSCI.md).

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
  if (!row) return jsonError(400, "Nie masz jeszcze planu.");

  try {
    const session = await stripeClient().billingPortal.sessions.create({
      customer: row.stripe_customer_id,
      return_url: `${site}/plan`,
      locale: "pl",
    });
    return Response.json({ url: session.url });
  } catch (error) {
    console.error("Nie udało się otworzyć panelu Stripe:", error);
    return jsonError(502, "Nie udało się otworzyć panelu planu. Czy w Stripe włączono Customer Portal (docs/PLATNOSCI.md)?");
  }
}
