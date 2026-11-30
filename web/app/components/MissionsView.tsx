"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// STRONA MISJI (lekcja 8). Lista misji i ich formularze przychodzą z GET /api/missions,
// więc nowa misja dopisana w agent/missions.ts (albo python/app/agent/missions.py)
// pojawia się tu sama. Wynik: raport albo tabela, z datą wykonania i źródłami.
// ============================================================

type Field = { nazwa: string; etykieta: string; typ: "text" | "textarea"; maxDlugosc: number; wymagane: boolean; podpowiedz: string };
type Mission = { id: string; nazwa: string; opis: string; pola: Field[] };
type Source = { nr: number; tytul: string; url: string };
type Report = { temat: string; podsumowanie: string; fakty: { tekst: string; zrodla: number[] }[]; wnioski: string[]; nieustalone: string[]; zrodla: Source[] };
type Comparison = { firmy: string[]; kryteria: string[]; tabela: string[][]; rekomendacja: string | null; uzasadnienie: string; zrodla: Source[] };
type RunResult = { missionId: string; wykonano: string; wynik: unknown };

export default function MissionsView() {
  const [missions, setMissions] = useState<Mission[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);

  useEffect(() => {
    api<{ missions: Mission[] }>("/api/missions")
      .then(({ missions: list }) => {
        setMissions(list);
        setSelected(list[0]?.id ?? "");
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  const mission = missions.find((item) => item.id === selected);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (!mission) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      setResult(await api<RunResult>("/api/missions/run", { method: "POST", body: JSON.stringify({ missionId: mission.id, input: values }) }));
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  }

  return (
    <div className="page">
      <h1>Misje</h1>
      <p className="muted">Agent wykonuje zadanie od danych do gotowego wyniku. Niczego nie wysyła: wynik czytasz Ty.</p>

      <div className="tabs mission-tabs" role="tablist">
        {missions.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === selected}
            onClick={() => {
              setSelected(item.id);
              setValues({});
              setResult(null);
              setError("");
            }}
          >
            {item.nazwa}
          </button>
        ))}
      </div>

      {mission && (
        <form className="card form" onSubmit={run}>
          <p className="muted">{mission.opis}</p>
          {mission.pola.map((field) => (
            <label key={field.nazwa}>
              {field.etykieta}
              {field.typ === "textarea" ? (
                <textarea
                  rows={6}
                  maxLength={field.maxDlugosc}
                  required={field.wymagane}
                  placeholder={field.podpowiedz}
                  value={values[field.nazwa] ?? ""}
                  onChange={(e) => setValues({ ...values, [field.nazwa]: e.target.value })}
                />
              ) : (
                <input
                  maxLength={field.maxDlugosc}
                  required={field.wymagane}
                  placeholder={field.podpowiedz}
                  value={values[field.nazwa] ?? ""}
                  onChange={(e) => setValues({ ...values, [field.nazwa]: e.target.value })}
                />
              )}
            </label>
          ))}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Agent pracuje…" : "Uruchom misję"}
          </button>
        </form>
      )}

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      {result && (
        <article className="card result">
          {result.missionId === "raport" && <ReportView report={result.wynik as Report} />}
          {result.missionId === "porownanie" && <ComparisonView data={result.wynik as Comparison} />}
          {!["raport", "porownanie"].includes(result.missionId) && <pre className="raw">{JSON.stringify(result.wynik, null, 2)}</pre>}
          <p className="small muted">Wykonano: {new Date(result.wykonano).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}</p>
        </article>
      )}
    </div>
  );
}

function Sources({ sources }: { sources: Source[] }) {
  if (!sources.length) return <p className="muted">Wyszukiwanie nie zwróciło żadnych źródeł.</p>;
  return (
    <ol className="source-list">
      {sources.map((source) => (
        <li key={source.nr} value={source.nr}>
          <a href={source.url} target="_blank" rel="noreferrer noopener">
            {source.tytul}
          </a>
        </li>
      ))}
    </ol>
  );
}

function ReportView({ report }: { report: Report }) {
  return (
    <>
      <h2>{report.temat}</h2>
      <h3>Podsumowanie</h3>
      <p>{report.podsumowanie}</p>
      <h3>Fakty</h3>
      <ul>
        {report.fakty.map((fakt) => (
          <li key={fakt.tekst}>
            {fakt.tekst} {fakt.zrodla.map((nr) => `[${nr}]`).join("")}
          </li>
        ))}
      </ul>
      <h3>Wnioski</h3>
      <ul>
        {report.wnioski.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      {report.nieustalone.length > 0 && (
        <>
          <h3>Czego nie udało się ustalić</h3>
          <ul>
            {report.nieustalone.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      <h3>Źródła</h3>
      <Sources sources={report.zrodla} />
    </>
  );
}

function ComparisonView({ data }: { data: Comparison }) {
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kryterium</th>
              {data.firmy.map((firma) => (
                <th key={firma}>{firma}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.kryteria.map((kryterium, row) => (
              <tr key={kryterium}>
                <th>{kryterium}</th>
                {data.tabela[row].map((cell, col) => (
                  <td key={col} className={cell === "brak danych" ? "muted" : ""}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Rekomendacja</h3>
      <p>
        <strong>{data.rekomendacja ?? "Brak podstaw do rekomendacji."}</strong> {data.uzasadnienie}
      </p>
      <h3>Źródła</h3>
      <Sources sources={data.zrodla} />
    </>
  );
}
