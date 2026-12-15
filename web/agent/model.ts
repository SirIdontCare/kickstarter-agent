import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { EMBEDDING_MODEL_ID, IMAGE_MODEL_ID, MAX_WEB_SEARCHES_PER_REPLY, MODEL_ID } from "./config";

// Jedno miejsce, w którym aplikacja łączy się z modelami (OpenRouter, klucz LABA).
// Klucz pochodzi z .env.local (lokalnie) albo z ustawień projektu na Vercel (online).

const openrouter = createOpenRouter({
  apiKey: process.env.OPENROUTER_API_KEY,
});

/** Model do rozmowy, misji, triage, briefingu i podsumowań. */
export function chatModel() {
  return openrouter.chat(MODEL_ID);
}

/** Model embeddingów do bazy wiedzy (ten sam przy zapisie dokumentów i przy pytaniach). */
export function embeddingModel() {
  return openrouter.textEmbeddingModel(EMBEDDING_MODEL_ID);
}

/** Model do generowania obrazów. */
export function imageModel() {
  return openrouter.imageModel(IMAGE_MODEL_ID);
}

/**
 * Wyszukiwanie w internecie wykonywane przez OpenRouter. Do nas wracają źródła (adresy stron),
 * na których model oparł odpowiedź. Każde wyszukanie kosztuje dodatkowo, poza tokenami.
 * max_uses: najwięcej wyszukań w jednym wywołaniu modelu (dokumentacja OpenRouter: „parameters”
 * narzędzia openrouter:web_search). Biblioteka nie zna jeszcze tego pola, dlatego podajemy je wprost.
 */
export function webSearchTool(maxUses: number = MAX_WEB_SEARCHES_PER_REPLY) {
  const args = {
    maxResults: 5,
    engine: "auto",
    parameters: { engine: "auto", max_results: 5, max_uses: maxUses },
  } as Parameters<typeof openrouter.tools.webSearch>[0];
  return openrouter.tools.webSearch(args);
}

export function isModelConfigured(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY);
}
