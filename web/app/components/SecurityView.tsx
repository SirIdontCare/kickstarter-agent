"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// PANEL BEZPIECZEŃSTWA (lekcja 10): logi (ostatnie zdarzenia), alerty (kto dziś przekroczył
// limit albo zużył 80% dziennej puli) i top użytkowników według tokenów zużytych dziś.
// ============================================================

type Overview = {
  dayStart: string;
  resetAt: string;
  dailyTokenLimit: number;
  ratePerHour: number;
  events: { id: number; createdAt: string; email: string; kind: string; reason: string }[];
  alerts: { email: string; powod: string }[];
  topUsers: { email: string; calls: number; inputTokens: number; outputTokens: number; limitHits: number }[];
};

const KIND: Record<string, string> = {
  odrzucone_wejscie: "odrzucone wejście",
  zatrzymana_odpowiedz: "zatrzymana odpowiedź",
  limit_godzinowy: "limit godzinowy",
  limit_dzienny: "limit dzienny",
};

const time = (iso: string) => new Date(iso).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" });

export default function SecurityView() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Overview>("/api/admin/security")
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, []);

  if (error) return <p className="notice page">{error}</p>;
  if (!data) return <p className="muted page">Ładowanie…</p>;

  const hoursLeft = Math.max(0, Math.round((new Date(data.resetAt).getTime() - Date.now()) / 3_600_000));
  return (
    <div className="page">
      <h1>Bezpieczeństwo</h1>
      <p className="muted">
        Bieżący dzień liczymy od {time(data.dayStart)} (czas polski); limit dzienny odnowi się za ok. {hoursLeft} godz. Limity:{" "}
        {data.ratePerHour} wywołań na godzinę, {data.dailyTokenLimit.toLocaleString("pl-PL")} tokenów dziennie na osobę.
      </p>

      <h2>Alerty</h2>
      {data.alerts.length === 0 ? (
        <p className="muted">Brak alertów dzisiaj.</p>
      ) : (
        <ul className="alerts">
          {data.alerts.map((alert) => (
            <li key={alert.email + alert.powod} className="notice">
              <strong>{alert.email}</strong>: {alert.powod}
            </li>
          ))}
        </ul>
      )}

      <h2>Top użytkowników dziś</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Użytkownik</th>
              <th>Wywołania</th>
              <th>Tokeny wej.</th>
              <th>Tokeny wyj.</th>
              <th>Blokady</th>
            </tr>
          </thead>
          <tbody>
            {data.topUsers.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  Dziś nikt jeszcze nie korzystał z agenta.
                </td>
              </tr>
            )}
            {data.topUsers.map((user) => (
              <tr key={user.email}>
                <td>{user.email}</td>
                <td>{user.calls}</td>
                <td>{user.inputTokens.toLocaleString("pl-PL")}</td>
                <td>{user.outputTokens.toLocaleString("pl-PL")}</td>
                <td>{user.limitHits}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Ostatnie zdarzenia</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kiedy</th>
              <th>Użytkownik</th>
              <th>Rodzaj</th>
              <th>Powód</th>
            </tr>
          </thead>
          <tbody>
            {data.events.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  Brak zdarzeń.
                </td>
              </tr>
            )}
            {data.events.map((event) => (
              <tr key={event.id}>
                <td>{time(event.createdAt)}</td>
                <td>{event.email}</td>
                <td>{KIND[event.kind] ?? event.kind}</td>
                <td>{event.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
