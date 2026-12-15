"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

// ============================================================
// BAZA WIEDZY (lekcja 6): dokumenty, z których agent bierze odpowiedzi o firmie.
// Dokumenty publiczne widzą wszyscy zalogowani, wewnętrzne tylko administrator (ADMIN_EMAILS),
// który też jako jedyny dodaje i usuwa dokumenty.
// Dokument dzielimy na akapity, a każdy akapit dostaje embedding.
// ============================================================

type Doc = { id: number; title: string; chunkCount: number; publiczny: boolean; createdAt: string };

export default function KnowledgeView() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [publiczny, setPubliczny] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<{ documents: Doc[]; canEdit: boolean }>("/api/knowledge");
      setDocs(data.documents);
      setCanEdit(data.canEdit);
    } catch (err) {
      setMessage(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const doc = await api<{ title: string; chunkCount: number }>("/api/knowledge", {
        method: "POST",
        body: JSON.stringify({ title, content, publiczny }),
      });
      setMessage(`Dodano „${doc.title}”: ${doc.chunkCount} fragmentów.`);
      setTitle("");
      setContent("");
      setPubliczny(true);
      await load();
    } catch (err) {
      setMessage(errorText(err));
    }
    setBusy(false);
  }

  async function remove(doc: Doc) {
    if (!window.confirm(`Usunąć „${doc.title}” z bazy wiedzy?`)) return;
    try {
      await api(`/api/knowledge/${doc.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setMessage(errorText(err));
    }
  }

  return (
    <div className="page">
      <h1>Baza wiedzy</h1>
      <p className="muted">
        Agent odpowiada na pytania o firmę tylko na podstawie tych dokumentów i podaje źródło. Przykład: cennik, regulamin,
        godziny otwarcia, najczęstsze pytania.
      </p>

      {canEdit ? (
        <form className="card form" onSubmit={add}>
          <label>
            Tytuł
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required placeholder="np. Cennik 2026" />
          </label>
          <label>
            Treść (akapity oddzielaj pustą linią, najwyżej 20 000 znaków)
            <textarea rows={10} value={content} onChange={(e) => setContent(e.target.value)} maxLength={20000} required />
          </label>
          <label className="check">
            <input type="checkbox" checked={publiczny} onChange={(e) => setPubliczny(e.target.checked)} />
            <span>
              Widoczny dla wszystkich zalogowanych (cennik, regulamin, FAQ).{" "}
              <span className="muted">Odznacz dla dokumentów wewnętrznych: zobaczy je tylko administrator.</span>
            </span>
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Dodaję…" : "Dodaj do bazy wiedzy"}
          </button>
        </form>
      ) : (
        <p className="card muted">Dokumenty dodaje administrator aplikacji.</p>
      )}

      {message && <p className="notice info">{message}</p>}

      <ul className="doc-list">
        {docs.length === 0 && <li className="muted">Baza wiedzy jest pusta.</li>}
        {docs.map((doc) => (
          <li key={doc.id} className="card row-between">
            <span>
              <strong>{doc.title}</strong>
              {!doc.publiczny && <span className="badge">wewnętrzny</span>}
              <span className="small muted">
                {" "}
                · {doc.chunkCount} fragmentów · {new Date(doc.createdAt).toLocaleDateString("pl-PL")}
              </span>
            </span>
            {canEdit && (
              <button type="button" className="ghost" onClick={() => remove(doc)}>
                Usuń
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
