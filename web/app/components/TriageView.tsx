"use client";

import { useState } from "react";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// TRIAGE MAILI (lekcja 8): wklejasz maile oddzielone linią „---”, agent sortuje je
// i przygotowuje szkice odpowiedzi. NICZEGO nie wysyła: szkic kopiujesz i wysyłasz sam.
// ============================================================

type Card =
  | { indeks: number; ok: true; nadawca: string; temat: string; kategoria: string; priorytet: string; uzasadnienie: string; szkic: string; zrodla: string[] }
  | { indeks: number; ok: false; blad: string };
type Result = { wykonano: string; podsumowanie: { wysoki: number; sredni: number; niski: number; bledy: number }; maile: Card[] };

const EXAMPLE = `Od: Marta Wilczek <marta@example.com>
Temat: Cena warsztatów dla grupy
Dzień dobry, chciałabym zapisać 8 osób na warsztaty w grudniu. Ile to kosztuje?
---
Od: Tomasz Rybak <t.rybak@example.com>
Temat: Nie mogę się zalogować
Od wczoraj nie mogę wejść do panelu. Zapisy kończą się jutro!`;

export default function TriageView() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState<number | null>(null);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      setResult(await api<Result>("/api/triage", { method: "POST", body: JSON.stringify({ text }) }));
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  }

  async function copy(card: Card) {
    if (!card.ok) return;
    await navigator.clipboard.writeText(card.szkic);
    setCopied(card.indeks);
    setTimeout(() => setCopied(null), 2000);
  }

  return (
    <div className="page">
      <h1>Triage poczty</h1>
      <p className="muted">Wklej maile oddzielone linią z trzema myślnikami (---), najwyżej 10 naraz. Szkice niczego nie wysyłają.</p>
      <form className="card form" onSubmit={run}>
        <textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder={EXAMPLE} required />
        <div className="row">
          <button type="submit" className="primary" disabled={busy || !text.trim()}>
            {busy ? "Agent sortuje…" : "Posortuj"}
          </button>
          <button type="button" className="ghost" onClick={() => setText(EXAMPLE)} disabled={busy}>
            Wstaw przykład
          </button>
        </div>
      </form>

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      {result && (
        <>
          <p className="summary-line">
            Priorytet wysoki: <strong>{result.podsumowanie.wysoki}</strong> · średni: <strong>{result.podsumowanie.sredni}</strong> · niski:{" "}
            <strong>{result.podsumowanie.niski}</strong>
            {result.podsumowanie.bledy > 0 && <> · błędy: {result.podsumowanie.bledy}</>}
          </p>
          <div className="cards">
            {result.maile.map((card) =>
              card.ok ? (
                <article key={card.indeks} className={`card triage-card prio-${card.priorytet === "wysoki" ? "high" : card.priorytet === "średni" ? "mid" : "low"}`}>
                  <p className="small muted">
                    Mail {card.indeks + 1} · {card.nadawca}
                  </p>
                  <h3>{card.temat}</h3>
                  <p className="row small">
                    <span className="badge">{card.kategoria}</span>
                    <span className="badge">priorytet: {card.priorytet}</span>
                  </p>
                  <p className="small">{card.uzasadnienie}</p>
                  {card.szkic.trim() ? (
                    <>
                      <pre className="draft">{card.szkic}</pre>
                      {card.zrodla.map((zrodlo) => (
                        <p key={zrodlo} className="small muted">
                          📎 Źródło: {zrodlo}
                        </p>
                      ))}
                      <button type="button" className="ghost" onClick={() => copy(card)}>
                        {copied === card.indeks ? "Skopiowano ✓" : "Kopiuj szkic"}
                      </button>
                    </>
                  ) : (
                    <p className="small muted">✓ Ten mail nie wymaga odpowiedzi.</p>
                  )}
                </article>
              ) : (
                <article key={card.indeks} className="card triage-card">
                  <p className="small muted">Mail {card.indeks + 1}</p>
                  <p className="notice">{card.blad}</p>
                </article>
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
