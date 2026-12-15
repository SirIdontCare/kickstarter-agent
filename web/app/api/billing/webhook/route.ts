import {
  BILLING_OFF,
  HANDLED_EVENTS,
  handleStripeEvent,
  isBillingConfigured,
  supabaseBillingStore,
  verifiedStripeEvent,
} from "@/lib/billing";
import { jsonError } from "@/lib/http";
import { stripeClient } from "@/lib/stripe";
import { ADMIN_DB_MISSING, isAdminDbConfigured, supabaseAdmin } from "@/lib/supabase-admin";

// POST /api/billing/webhook: zdarzenia ze Stripe (płatność, odnowienie, rezygnacja).
// Dostęp: podpis w nagłówku Stripe-Signature (sekret STRIPE_WEBHOOK_SECRET). Bez poprawnego podpisu: 401.
// Błąd zapisu = 500, wtedy Stripe ponowi zdarzenie. Zdarzenie przyjęte drugi raz niczego nie psuje.

const MAX_BODY_CHARS = 1_000_000;

export async function POST(req: Request) {
  const signature = req.headers.get("stripe-signature");
  if (!signature) return jsonError(401, "Brak dostępu.");
  if (!isBillingConfigured()) return jsonError(404, BILLING_OFF);
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);

  const payload = await req.text();
  if (payload.length > MAX_BODY_CHARS) return jsonError(413, "Zdarzenie jest za duże.");
  const stripe = stripeClient();
  let event;
  try {
    event = verifiedStripeEvent(stripe, payload, signature, process.env.STRIPE_WEBHOOK_SECRET!.trim());
  } catch {
    return jsonError(401, "Brak dostępu.");
  }
  if (!HANDLED_EVENTS.includes(event.type)) return Response.json({ received: true });

  try {
    const result = await handleStripeEvent(event, stripe.subscriptions, supabaseBillingStore(supabaseAdmin()));
    return Response.json({ received: true, result });
  } catch (error) {
    console.error("Nie udało się zapisać planu ze zdarzenia Stripe:", error);
    return jsonError(500, "Nie udało się zapisać planu.");
  }
}
