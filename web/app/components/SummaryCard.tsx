"use client";

import type { Summary } from "@/lib/api-client";

// Karta z typowanym wynikiem POST /api/summary: zawsze te same trzy pola.

export default function SummaryCard({ summary, onClose }: { summary: Summary; onClose: () => void }) {
  return (
    <aside className="summary" aria-label="Podsumowanie rozmowy">
      <div className="summary-head">
        <strong>{summary.temat}</strong>
        <button type="button" className="ghost" onClick={onClose} aria-label="Zamknij podsumowanie">
          ×
        </button>
      </div>
      <List title="Najważniejsze" items={summary.najwazniejsze} />
      <List title="Następne kroki" items={summary.nastepne_kroki} />
    </aside>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <>
      <p className="summary-title">{title}</p>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  );
}
