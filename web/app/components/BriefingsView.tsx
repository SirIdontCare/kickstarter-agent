"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";
import Markdown from "./Markdown";

// ============================================================
// RAPORTY (lekcja 9): poranne briefingi (cron albo ręcznie) i reakcje na zdarzenia z webhooka.
// Każdy wpis: tytuł, data i godzina (czas polski), wyzwalacz, status i pierwsze zdanie treści;
// kliknięcie rozwija całość.
// ============================================================

type Briefing = { id: number; createdAt: string; trigger: string; status: string; content: string; eventType: string | null };

const TRIGGER: Record<string, string> = { cron: "automatycznie", reczny: "ręcznie", webhook: "webhook" };
const STATUS: Record<string, string> = { ok: "ok", czesciowy: "częściowy", blad: "błąd" };

function title(item: Briefing): string {
  return item.trigger === "webhook" ? `Zdarzenie: ${item.eventType?.replaceAll("_", " ") ?? "z innego systemu"}` : "Poranny briefing";
}

/** "2026-12-15T05:00:12Z" → "15 grudnia 2026, 06:00" (czas polski). */
function when(iso: string): string {
  return new Date(iso).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", dateStyle: "long", timeStyle: "short" });
}

/** Początek treści bez znaczków Markdown, najwyżej ok. 140 znaków (ucięty na spacji): podgląd na zwiniętej liście. */
function preview(content: string): string {
  const plain = content.replace(/[#*_`>|]+/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= 140) return plain;
  const cut = plain.slice(0, 140);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 80 ? cut.lastIndexOf(" ") : 140).trimEnd()}…`;
}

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
        Poranny briefing powstaje codziennie o 5:00 UTC, czyli o 6:00 zimą i o 7:00 latem (Vercel Cron, plik vercel.json). Reakcje
        na zdarzenia przychodzą przez webhook. Godziny na liście są w czasie polskim.
      </p>
      {message && <p className="notice info">{message}</p>}
      {items.length === 0 && <p className="muted">Jeszcze nie ma raportów.</p>}
      {items.map((item) => (
        <details key={item.id} className="card briefing">
          <summary>
            <span className="briefing-head">
              <strong>{title(item)}</strong>
              <span className="small muted">{when(item.createdAt)}</span>
              <span className="badge">{TRIGGER[item.trigger] ?? item.trigger}</span>
              <span className={`badge status-${item.status}`}>{STATUS[item.status] ?? item.status}</span>
            </span>
            <span className="briefing-preview small muted">{preview(item.content)}</span>
          </summary>
          <Markdown text={item.content} className="briefing-body md" />
        </details>
      ))}
    </div>
  );
}
