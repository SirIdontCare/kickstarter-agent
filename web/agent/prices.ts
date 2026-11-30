// ============================================================
// CENNIK MODELI do szacowania kosztów w /admin/dashboard (lekcja 11).
// USD za 1 milion tokenów, z kart modeli na OpenRouter (stan z kursowej tabeli
// MODELE_DO_CWICZEN.md, 2.11.2026). Ceny się zmieniają: to SZACUNEK, nie rachunek.
// Model spoza listy = koszt nieznany (panel pokaże, ilu wywołań to dotyczy).
// Ten sam cennik ma wersja Python: python/app/agent/prices.py.
// ============================================================

export type Price = { input: number; output: number };

export const PRICES_USD_PER_MILLION: Record<string, Price> = {
  "openai/gpt-6-luna": { input: 0.1, output: 0.5 },
  "google/gemini-3.8-flash": { input: 0.75, output: 3.75 },
  "openai/gpt-6.1-terra": { input: 1.0, output: 5.0 },
  "anthropic/claude-sonnet-5.5": { input: 2.0, output: 10.0 },
  "openai/text-embedding-3-small": { input: 0.02, output: 0 },
};

/** Szacowany koszt w USD albo null, gdy modelu nie ma w cenniku. */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICES_USD_PER_MILLION[model];
  if (!price) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
