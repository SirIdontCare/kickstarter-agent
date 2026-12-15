import { MAX_WEB_SEARCHES_PER_REPLY } from "./config";

// ============================================================
// LIMIT WYSZUKAŃ W INTERNECIE NA JEDNĄ ODPOWIEDŹ (i jedną misję).
// Wyszukiwanie wykonuje OpenRouter, więc nie widzimy go jako zwykłego wywołania narzędzia.
// OpenRouter podaje jednak w zużyciu każdego kroku, ile wyszukań zrobił:
// usage.raw.server_tool_use_details.web_search_requests. Gdy tej liczby brak, a krok ma źródła
// z internetu, liczymy jedno wyszukanie (ostrożnie, żeby limit działał zawsze).
// ============================================================

type StepLike = {
  usage: { raw?: unknown };
  sources?: readonly { sourceType: string }[];
};

/** Ile wyszukań w internecie zrobiły dotychczasowe kroki tej odpowiedzi. */
export function searchesUsed(steps: readonly StepLike[]): number {
  let total = 0;
  for (const step of steps) {
    const reported = (step.usage.raw as { server_tool_use_details?: { web_search_requests?: unknown } } | undefined)
      ?.server_tool_use_details?.web_search_requests;
    if (typeof reported === "number" && reported >= 0) total += reported;
    else if (step.sources?.some((source) => source.sourceType === "url")) total += 1;
  }
  return total;
}

/** Czy limit wyszukań tej odpowiedzi już się wyczerpał (wtedy następne kroki idą bez wyszukiwarki). */
export function searchBudgetSpent(steps: readonly StepLike[], max: number = MAX_WEB_SEARCHES_PER_REPLY): boolean {
  return searchesUsed(steps) >= max;
}
