import type { LanguageModel } from "ai";
import { z } from "zod";
import { addInto, addUsage, newUsage, structure, webResearcher, type Researcher, type Source, type Usage } from "./research";

// ============================================================
// MISJE (lekcja 8): zadania od danych wejściowych do gotowego wyniku na ekranie.
// Agent niczego nie wysyła: wynik to raport albo tabela do przeczytania przez człowieka.
//
// Nową misję dodajesz w JEDNYM miejscu: dopisz obiekt do listy MISSIONS (nazwa, opis,
// pola formularza, schemat wyniku, instrukcja i funkcja run). Strona /misje pokaże ją sama.
// Ta sama lista jest w wersji Python: python/app/agent/missions.py.
// ============================================================

export type MissionField = {
  nazwa: string;
  etykieta: string;
  typ: "text" | "textarea";
  maxDlugosc: number;
  wymagane: boolean;
  podpowiedz: string;
};

/** research = wyszukiwanie (w testach podmienione), meter = licznik zużycia całej misji, także nieudanej. */
export type MissionContext = { research: Researcher; model?: LanguageModel; meter?: Usage };

export type Mission = {
  id: string;
  nazwa: string;
  opis: string;
  pola: MissionField[];
  run(input: Record<string, string>, ctx: MissionContext): Promise<{ wynik: unknown; usage: Usage }>;
};

/** Błąd danych wejściowych misji: komunikat po polsku dla użytkownika (400). */
export class MissionInputError extends Error {}

// ---------- Misja 1: Raport ----------

const reportSchema = z.object({
  podsumowanie: z.string().min(1).describe("Dokładnie 3 zdania podsumowania"),
  fakty: z
    .array(
      z.object({
        tekst: z.string().min(1).describe("Jeden fakt z notatek"),
        zrodla: z.array(z.number().int()).describe("Numery źródeł z listy, np. [1, 3]"),
      }),
    )
    .max(8)
    .describe("4-6 faktów, każdy z numerami źródeł"),
  wnioski: z.array(z.string()).max(3).describe("2-3 wnioski: tylko interpretacje, bez nowych faktów"),
  nieustalone: z.array(z.string()).max(5).describe("Czego nie udało się ustalić"),
});

export type Report = z.infer<typeof reportSchema> & { temat: string; zrodla: Source[] };

const REPORT_INSTRUCTIONS =
  "Piszesz raport po polsku na podstawie notatek z wyszukiwania. Fakty bierzesz WYŁĄCZNIE z notatek i przy każdym " +
  "podajesz numery źródeł z listy (tylko numery, które są na liście). Fakt bez źródła pomiń. Wnioski to interpretacje. " +
  "Czego notatki nie mówią, wpisz do „nieustalone”. Gdy nie ma źródeł, napisz to w podsumowaniu.";

const report: Mission = {
  id: "raport",
  nazwa: "Raport",
  opis: "Agent szuka informacji w internecie i pisze raport z faktami, wnioskami i źródłami.",
  pola: [
    { nazwa: "temat", etykieta: "Temat raportu", typ: "text", maxDlugosc: 200, wymagane: true, podpowiedz: "np. Rynek kawiarni specialty w Polsce w 2026" },
  ],
  async run(input, ctx) {
    const temat = input.temat;
    const research = await ctx.research(`Zbierz aktualne informacje na temat: ${temat}`);
    addInto(ctx.meter, research.usage);
    const { wynik, usage } = await structure(reportSchema, REPORT_INSTRUCTIONS, research, `Raport na temat: ${temat}`, ctx.model, ctx.meter);
    const numbers = new Set(research.zrodla.map((source) => source.nr));
    const fakty = wynik.fakty
      .map((fakt) => ({ ...fakt, zrodla: [...new Set(fakt.zrodla)].filter((nr) => numbers.has(nr)) }))
      .filter((fakt) => fakt.zrodla.length > 0);
    const result: Report = { ...wynik, fakty, temat, zrodla: research.zrodla };
    return { wynik: result, usage: addUsage(research.usage, usage) };
  },
};

// ---------- Misja 2: Porównanie trzech firm ----------

const NO_DATA = "brak danych";

const comparisonSchema = z.object({
  tabela: z
    .array(z.array(z.string()))
    .describe("Wiersze = kryteria (w podanej kolejności), kolumny = firmy (w podanej kolejności). Brak informacji: „brak danych”."),
  rekomendacja: z.string().nullable().describe("„Najlepszy wybór, jeśli zależy Ci na …” albo null, gdy brakuje danych"),
  uzasadnienie: z.string().describe("Jedno zdanie uzasadnienia, wynikające z tabeli"),
});

export type Comparison = { firmy: string[]; kryteria: string[]; zrodla: Source[] } & z.infer<typeof comparisonSchema>;

const COMPARISON_INSTRUCTIONS =
  `Porównujesz trzy firmy lub produkty według tych samych kryteriów, tylko na podstawie notatek. ` +
  `Gdy notatki czegoś nie mówią, wpisz „${NO_DATA}”: nie zgaduj i nie wpisuj zera. Rekomendacja wynika z tabeli ` +
  `i ma warunek: „najlepszy wybór, jeśli zależy Ci na …”. Gdy w tabeli jest dużo braków, rekomendacja = null.`;

function parseCriteria(raw: string): string[] {
  const criteria = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (criteria.length < 2 || criteria.length > 5) throw new MissionInputError("Podaj od 2 do 5 kryteriów, po przecinku.");
  return criteria;
}

const comparison: Mission = {
  id: "porownanie",
  nazwa: "Porównanie trzech firm",
  opis: "Agent szuka informacji o trzech firmach lub produktach i porównuje je w tabeli według Twoich kryteriów.",
  pola: [
    { nazwa: "firma1", etykieta: "Firma lub produkt 1", typ: "text", maxDlugosc: 80, wymagane: true, podpowiedz: "np. Notion" },
    { nazwa: "firma2", etykieta: "Firma lub produkt 2", typ: "text", maxDlugosc: 80, wymagane: true, podpowiedz: "np. Trello" },
    { nazwa: "firma3", etykieta: "Firma lub produkt 3", typ: "text", maxDlugosc: 80, wymagane: true, podpowiedz: "np. Asana" },
    { nazwa: "kryteria", etykieta: "Kryteria (po przecinku, 2-5)", typ: "text", maxDlugosc: 200, wymagane: true, podpowiedz: "np. cena, darmowy plan, aplikacja mobilna" },
  ],
  async run(input, ctx) {
    const firmy = [input.firma1, input.firma2, input.firma3];
    const kryteria = parseCriteria(input.kryteria);
    const research = await ctx.research(
      `Znajdź informacje o: ${firmy.join(", ")}. Dla każdej sprawdź: ${kryteria.join(", ")}.`,
    );
    addInto(ctx.meter, research.usage);
    const zadanie = `Firmy (kolumny): ${firmy.join(" | ")}\nKryteria (wiersze): ${kryteria.join(" | ")}`;
    const { wynik, usage } = await structure(comparisonSchema, COMPARISON_INSTRUCTIONS, research, zadanie, ctx.model, ctx.meter);

    // Tabela zawsze ma kształt kryteria × firmy; puste komórki = brak danych.
    const tabela = kryteria.map((_, row) =>
      firmy.map((__, col) => (wynik.tabela[row]?.[col] ?? "").trim() || NO_DATA),
    );
    const cells = tabela.flat();
    const missing = cells.filter((cell) => cell.toLowerCase() === NO_DATA).length;
    const tooLittle = missing > cells.length / 2 || research.zrodla.length === 0;
    const result: Comparison = {
      firmy,
      kryteria,
      tabela,
      rekomendacja: tooLittle ? null : wynik.rekomendacja,
      uzasadnienie: tooLittle ? "W tabeli brakuje zbyt wielu danych, żeby rzetelnie coś polecić." : wynik.uzasadnienie,
      zrodla: research.zrodla,
    };
    return { wynik: result, usage: addUsage(research.usage, usage) };
  },
};

/** Wszystkie misje. Nową dopisz tutaj (i w python/app/agent/missions.py). */
export const MISSIONS: Mission[] = [report, comparison];

/** Sprawdza pola formularza misji i zwraca oczyszczone wartości albo zgłasza MissionInputError. */
export function validateMissionInput(mission: Mission, raw: unknown): Record<string, string> {
  const data = (raw ?? {}) as Record<string, unknown>;
  const clean: Record<string, string> = {};
  for (const field of mission.pola) {
    const value = typeof data[field.nazwa] === "string" ? (data[field.nazwa] as string).trim() : "";
    if (field.wymagane && !value) throw new MissionInputError(`Uzupełnij pole „${field.etykieta}”.`);
    if (value.length > field.maxDlugosc) {
      throw new MissionInputError(`Pole „${field.etykieta}” może mieć najwyżej ${field.maxDlugosc} znaków.`);
    }
    clean[field.nazwa] = value;
  }
  return clean;
}

export function defaultMissionContext(): MissionContext {
  return { research: webResearcher(), meter: newUsage() };
}
