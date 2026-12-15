// ============================================================
// TEKSTY NARZĘDZI W CZACIE.
// Klucz to nazwa narzędzia (taka sama w agent/tools.ts i w wersji Python).
// Gdy dodajesz narzędzie, dopisz tu jego etykietę; bez niej czat pokaże samą nazwę.
// ============================================================

/** Etykieta narzędzia nad odpowiedzią agenta. */
export const TOOL_LABELS: Record<string, string> = {
  wyszukiwanie: "🔎 Wyszukiwanie w internecie",
  generuj_obraz: "🎨 Generowanie obrazu",
  pogoda: "🌤️ Pogoda",
  waluty: "💱 Kursy walut",
  swieta: "📅 Dni wolne",
  wikipedia: "📚 Wikipedia",
  czytaj_strone: "🌐 Czytanie strony",
  kalkulator: "🧮 Kalkulator",
  czas: "🕒 Data i czas",
  pokaz_notatki: "📒 Odczyt notatek",
  zapisz_notatke: "✍️ Zapis notatki",
  zapisz_profil: "🧠 Zapamiętuję",
  szukaj_w_bazie_wiedzy: "📎 Baza wiedzy",
  diagnostyka: "🩺 Diagnostyka",
};

/** Pytanie przy narzędziu, które czeka na zatwierdzenie (TOOL_APPROVAL w agent/tools.ts). */
export const APPROVAL_QUESTIONS: Record<string, string> = {
  zapisz_notatke: "Agent chce zapisać notatkę:",
  zapisz_profil: "Agent chce zapamiętać o Tobie:",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? `🔧 ${name}`;
}

/** Etykieta narzędzia w linii „Kroki: …” pod odpowiedzią: sam tekst, bez ikony („Pogoda”, „Dni wolne”). */
export function stepLabel(name: string): string {
  return toolLabel(name).replace(/^[^\p{L}\p{N}]+/u, "").trim() || name;
}

export function approvalQuestion(name: string): string {
  return APPROVAL_QUESTIONS[name] ?? `Agent chce użyć narzędzia ${name}:`;
}
