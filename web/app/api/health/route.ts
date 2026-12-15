import { MODEL_ID } from "@/agent/config";
import { isModelConfigured } from "@/agent/model";
import { adminEmails } from "@/lib/admin";
import { isBillingConfigured } from "@/lib/billing";
import { isAuthConfigured } from "@/lib/supabase-server";

// GET /api/health: szybka diagnoza bez logowania. Pokazuje, który "mózg" odpowiada
// (web albo python), jaki model jest ustawiony i czy są zmienne (tak/nie, bez wartości).

export function GET() {
  return Response.json({
    ok: true,
    backend: "web",
    model: MODEL_ID,
    openrouterKey: isModelConfigured(),
    supabase: isAuthConfigured(),
    supabaseSecret: Boolean(process.env.SUPABASE_SECRET_KEY),
    adminEmails: adminEmails().length > 0,
    cronSecret: Boolean(process.env.CRON_SECRET),
    webhookSecret: Boolean(process.env.WEBHOOK_SECRET),
    billing: isBillingConfigured(), // moduł płatności: są STRIPE_SECRET_KEY, STRIPE_PRICE_ID i STRIPE_WEBHOOK_SECRET
  });
}
