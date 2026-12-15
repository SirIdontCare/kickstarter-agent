import "server-only"; // ten plik wolno importować tylko po stronie serwera
import Stripe from "stripe";

// ============================================================
// KLIENT STRIPE (moduł płatności, lib/billing.ts). Klucz STRIPE_SECRET_KEY to sekret:
// tylko serwer, nigdy z przedrostkiem NEXT_PUBLIC_. Do nauki używaj klucza testowego (sk_test_).
// ============================================================

export function stripeClient(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("Brakuje STRIPE_SECRET_KEY w konfiguracji serwera.");
  return new Stripe(key);
}

/** Adres aplikacji, na który Stripe odsyła po płatności (NEXT_PUBLIC_SITE_URL), bez ukośnika na końcu. */
export function siteUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "");
  return url && /^https?:\/\//.test(url) ? url : null;
}

export const SITE_URL_MISSING = "Brak NEXT_PUBLIC_SITE_URL w konfiguracji serwera (adres aplikacji, na który wraca płatność).";
