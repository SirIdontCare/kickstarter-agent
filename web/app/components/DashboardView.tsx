"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// DASHBOARD (lekcja 11): użytkownicy, rozmowy, tokeny i koszty z ostatnich 7 albo 30 dni.
// Liczy serwer (GET /api/admin/dashboard) z tabel usage_log i chats. Koszt to SZACUNEK
// z cennika modeli (agent/prices.ts). Dni bez danych są na wykresie jako zero.
// ============================================================

type Dashboard = {
  days: number;
  since: string;
  tiles: { users: number; chats: number; inputTokens: number; outputTokens: number; costUsd: number | null; unknownCostCalls: number };
  series: { day: string; users: number; chats: number; inputTokens: number; outputTokens: number; costUsd: number }[];
};

const number = (value: number) => value.toLocaleString("pl-PL");
/** Kwota po polsku: „0,04 USD”; małe kwoty z większą liczbą miejsc, żeby nie wyszło „0,00”. */
const usd = (value: number) =>
  `${value.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 4 : 2 })} USD`;
/** "2026-12-09" → "9.12" (oś wykresu) albo "9.12.2026" (podpowiedź i podpisy). */
const shortDay = (day: string) => `${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}`;
const fullDay = (day: string) => `${shortDay(day)}.${day.slice(0, 4)}`;
// Podpowiedź na wykresie w kolorach motywu (jasny i ciemny).
const tooltipStyle = { background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" };

export default function DashboardView() {
  const [days, setDays] = useState<7 | 30>(7);
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setData(null);
    api<Dashboard>(`/api/admin/dashboard?days=${days}`)
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, [days]);

  const period = data ? `ostatnie ${data.days} dni (od ${fullDay(data.since)})` : "";
  return (
    <div className="page">
      <div className="row-between">
        <h1>Dashboard</h1>
        <div className="tabs" role="tablist">
          {([7, 30] as const).map((value) => (
            <button key={value} type="button" role="tab" aria-selected={days === value} onClick={() => setDays(value)}>
              {value} dni
            </button>
          ))}
        </div>
      </div>
      {error && <p className="notice">{error}</p>}
      {!data && !error && <p className="muted">Ładowanie…</p>}
      {data && (
        <>
          <div className="tiles">
            {/* Źródła liczb dla programisty: users i tokeny z usage_log, rozmowy z chats, koszt z agent/prices.ts. */}
            <Tile label="Aktywni użytkownicy" value={number(data.tiles.users)} source={`osoby, które korzystały z agenta · ${period}`} />
            <Tile label="Nowe rozmowy" value={number(data.tiles.chats)} source={period} />
            <Tile
              label="Tokeny"
              value={`${number(data.tiles.inputTokens)} / ${number(data.tiles.outputTokens)}`}
              source={`wysłane do modelu / odpowiedzi modelu · ${period}`}
            />
            <Tile
              label="Koszt (szacunek)"
              value={data.tiles.costUsd === null ? "brak danych" : usd(data.tiles.costUsd)}
              source={
                `z cennika modeli · ${period}` +
                (data.tiles.unknownCostCalls ? ` · bez ceny: ${data.tiles.unknownCostCalls} wywołań` : "")
              }
            />
          </div>

          <h2>Tokeny dzień po dniu</h2>
          <div className="chart">
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.series}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="day" tickFormatter={shortDay} />
                <YAxis tickFormatter={number} width={64} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={(day) => fullDay(String(day))}
                  formatter={(value) => number(Number(value))}
                  cursor={{ fill: "var(--accent-soft)" }}
                />
                <Legend />
                <Bar dataKey="inputTokens" name="wejściowe" stackId="t" fill="#2f5bea" />
                <Bar dataKey="outputTokens" name="wyjściowe" stackId="t" fill="#8aa4f5" />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <h2>Użytkownicy i rozmowy</h2>
          <div className="chart">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={data.series}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="day" tickFormatter={shortDay} />
                <YAxis allowDecimals={false} width={64} />
                <Tooltip contentStyle={tooltipStyle} labelFormatter={(day) => fullDay(String(day))} />
                <Legend />
                <Line type="monotone" dataKey="users" name="aktywni użytkownicy" stroke="#1f7a4d" />
                <Line type="monotone" dataKey="chats" name="nowe rozmowy" stroke="#b45309" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, source }: { label: string; value: string; source: string }) {
  return (
    <div className="card tile">
      <p className="small muted">{label}</p>
      <p className="tile-value">{value}</p>
      <p className="small muted">{source}</p>
    </div>
  );
}
