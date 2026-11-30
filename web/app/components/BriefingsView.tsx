"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// RAPORTY (lekcja 9): poranne briefingi (cron albo ręcznie) i reakcje na zdarzenia z webhooka.
// Każdy wpis: data i godzina (czas polski), wyzwalacz, status; kliknięcie rozwija treść.
// ============================================================

type Briefing = { id: number; createdAt: string; trigger: string; status: string; content: string; eventType: string | null };

const TRIGGER: Record<string, string> = { cron: "cron", reczny: "ręcznie", webhook: "webhook" };
const STATUS: Record<string, string> = { ok: "ok", czesciowy: "częściowy", blad: "błąd" };

export default function BriefingsView() {
  const [items, setItems] = useState<Briefing[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      setItems((await api<{ briefings: Briefing[] }>("/api/briefings")).briefings);
    } catch (err) {
      setMessage(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runNow() {
    setBusy(true);
    setMessage("");
    try {
      const result = await api<{ status: string; message: string }>("/api/briefings/run", { method: "POST" });
      setMessage(`${result.message} Status: ${STATUS[result.status] ?? result.status}.`);
      await load();
    } catch (err) {
      setMessage(errorText(err));
    }
    setBusy(false);
  }

  return (
    <div className="page">
      <div className="row-between">
        <h1>Raporty</h1>
        <button type="button" className="primary" onClick={runNow} disabled={busy}>
          {busy ? "Agent pracuje…" : "Utwórz briefing teraz"}
        </button>
      </div>
      <p className="muted">
        Poranny briefing powstaje codziennie o 6:00 (Vercel Cron, plik vercel.json). Reakcje na zdarzenia przychodzą przez webhook.
      </p>
      {message && <p className="notice info">{message}</p>}
      {items.length === 0 && <p className="muted">Jeszcze nie ma raportów.</p>}
      {items.map((item) => (
        <details key={item.id} className="card briefing">
          <summary>
            <span>{new Date(item.createdAt).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })} (czas polski)</span>
            <span className="badge">{TRIGGER[item.trigger] ?? item.trigger}</span>
            {item.eventType && <span className="badge">{item.eventType}</span>}
            <span className={`badge status-${item.status}`}>{STATUS[item.status] ?? item.status}</span>
          </summary>
          <p className="pre">{item.content}</p>
        </details>
      ))}
    </div>
  );
}
