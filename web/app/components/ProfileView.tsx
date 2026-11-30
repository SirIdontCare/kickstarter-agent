"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

// PROFIL (lekcja 5): co agent pamięta o zalogowanej osobie. Przycisk „Zapomnij” usuwa profil.

type Profile = { name: string | null; preferences: Record<string, string> };

export default function ProfileView() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<Profile>("/api/profile")
      .then(setProfile)
      .catch((err) => setMessage(errorText(err)));
  }, []);

  async function forget() {
    if (!window.confirm("Agent zapomni wszystko, co o Tobie zapamiętał. Kontynuować?")) return;
    try {
      await api("/api/profile", { method: "DELETE" });
      setProfile({ name: null, preferences: {} });
      setMessage("Profil usunięty.");
    } catch (err) {
      setMessage(errorText(err));
    }
  }

  const entries = Object.entries(profile?.preferences ?? {});
  return (
    <div className="page">
      <h1>Co agent o Tobie pamięta</h1>
      <p className="muted">Agent zapisuje tu to, co powiesz o sobie wprost, np. „Mam na imię Ada, wolę krótkie odpowiedzi”.</p>
      <div className="card">
        {!profile && !message && <p className="muted">Ładowanie…</p>}
        {profile && !profile.name && entries.length === 0 && <p className="muted">Profil jest pusty.</p>}
        {profile?.name && (
          <p>
            <strong>Imię:</strong> {profile.name}
          </p>
        )}
        {entries.length > 0 && (
          <dl className="facts">
            {entries.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {(profile?.name || entries.length > 0) && (
          <button type="button" className="ghost" onClick={forget}>
            Zapomnij mnie
          </button>
        )}
      </div>
      {message && <p className="notice info">{message}</p>}
    </div>
  );
}
