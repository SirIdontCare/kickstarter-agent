"use client";

import { useCallback, useEffect, useState } from "react";
import { PLAN } from "@/agent/config";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// PLAN (moduł płatności, docs/PLATNOSCI.md). Stan planu z GET /api/billing.
// „Wykup dostęp” i „Zarządzaj planem” prowadzą na strony Stripe: kartę wpisuje się tam, nie u nas.
// Po płatności Stripe odsyła tu z ?platnosc=ok. Sam powrót niczego nie włącza: plan włącza
// zdarzenie ze Stripe (webhook), więc przez kilka sekund sprawdzamy, czy już dotarło.
// ============================================================

type Billing =
  | { enabled: false }
  | {
      enabled: true;
      admin: boolean;
      active: boolean;
      status: string | null;
      currentPeriodEnd: string | null;
      cancelAtPeriodEnd: boolean;
      price: string | null;
    };

const STATUS_LABELS: Record<string, string> = {
  active: "aktywny",
  trialing: "okres próbny",
  past_due: "aktywny, płatność do ponowienia",
  canceled: "zakończony",
  unpaid: "nieopłacony",
  incomplete: "płatność niedokończona",
  incomplete_expired: "płatność wygasła",
  paused: "wstrzymany",
};

function dateText(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric" }) : "";
}

export default function PlanView() {
  const [billing, setBilling] = useState<Billing | null>(null);
  const [message, setMessage] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const data = await api<Billing>("/api/billing");
    setBilling(data);
    return data;
  }, []);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("platnosc");
    if (result === "anulowana") setInfo("Płatność przerwana. Nic nie zostało pobrane.");
    if (result === "ok") setInfo("Dziękujemy! Czekamy na potwierdzenie ze Stripe…");

    let cancelled = false;
    (async () => {
      try {
        let data = await load();
        // Zdarzenie ze Stripe dociera zwykle w kilka sekund: sprawdzamy jeszcze 5 razy co 2 s.
        for (let attempt = 0; result === "ok" && data.enabled && !data.active && attempt < 5 && !cancelled; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          data = await load();
        }
        if (result === "ok" && !cancelled) {
          setInfo(
            data.enabled && data.active
              ? "Dziękujemy! Plan jest aktywny."
              : "Płatność przyjęta. Plan włączy się, gdy dotrze potwierdzenie ze Stripe: odśwież stronę za chwilę.",
          );
        }
      } catch (err) {
        if (!cancelled) setMessage(errorText(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function go(path: "/api/billing/checkout" | "/api/billing/portal") {
    setBusy(true);
    setMessage("");
    try {
      const { url } = await api<{ url: string }>(path, { method: "POST" });
      window.location.assign(url);
    } catch (err) {
      setMessage(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <h1>Plan</h1>
      {!billing && !message && <p className="muted">Ładowanie…</p>}
      {billing && !billing.enabled && <p className="muted">Płatności są wyłączone: aplikacja jest bezpłatna.</p>}

      {billing?.enabled && (
        <div className="card plan-card">
          <div className="row-between">
            <h2>{PLAN.name}</h2>
            {billing.price && <span className="plan-price">{billing.price}</span>}
          </div>

          {billing.active ? (
            <>
              <p>
                Stan: <strong>{STATUS_LABELS[billing.status ?? ""] ?? billing.status}</strong>
              </p>
              {billing.currentPeriodEnd && (
                <p className="muted">
                  {billing.cancelAtPeriodEnd ? "Plan kończy się" : "Następna płatność"} {dateText(billing.currentPeriodEnd)}.
                </p>
              )}
              <button type="button" className="ghost" disabled={busy} onClick={() => go("/api/billing/portal")}>
                Zarządzaj planem
              </button>
              <p className="small muted">Zmiana karty, faktury i rezygnacja są w panelu Stripe.</p>
            </>
          ) : (
            <>
              <ul className="plan-perks">
                {PLAN.perks.map((perk) => (
                  <li key={perk}>{perk}</li>
                ))}
              </ul>
              {billing.admin && <p className="small muted">Jako administrator masz dostęp bez planu.</p>}
              {billing.status && (
                <p className="small muted">Poprzedni plan: {STATUS_LABELS[billing.status] ?? billing.status}.</p>
              )}
              <button type="button" className="primary" disabled={busy} onClick={() => go("/api/billing/checkout")}>
                {busy ? "Otwieram płatność…" : "Wykup dostęp"}
              </button>
              <p className="small muted">Płatność obsługuje Stripe. Dane karty nie trafiają do tej aplikacji.</p>
            </>
          )}
          {billing.status && !billing.active && (
            <button type="button" className="ghost" disabled={busy} onClick={() => go("/api/billing/portal")}>
              Faktury i dane płatności
            </button>
          )}
        </div>
      )}

      {info && <p className="notice info">{info}</p>}
      {message && (
        <p className="notice" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}
