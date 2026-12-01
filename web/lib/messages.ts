import type { UIMessage } from "ai";

// ============================================================
// LEKKIE WIADOMOŚCI: zdjęcia i wygenerowane obrazy to setki kilobajtów,
// więc w historii rozmowy ich nie trzymamy. Używa tego serwer (zapis, sprawdzanie zapytań)
// i przeglądarka (components/Chat.tsx), zanim wyśle rozmowę: Vercel przyjmuje najwyżej 4,5 MB.
// ============================================================

export const IMAGE_PLACEHOLDER = "[zdjęcie]";

/** Numer ostatniej wiadomości użytkownika albo -1. */
export function lastUserIndex(messages: UIMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return i;
  return -1;
}

/**
 * Lżejsza rozmowa: zdjęcia zastępujemy tekstem „[zdjęcie]”, a wygenerowane obrazy polem obraz: null.
 * Gdy keepLastFiles = true, zdjęcia z ostatniej wiadomości użytkownika zostają (model ma je zobaczyć,
 * także gdy rozmowa wraca po kliknięciu "Zatwierdź" i ostatnia wiadomość jest od agenta).
 * Tak trzymamy rozmowy w bazie (lib/chats.ts) i tak liczymy ich rozmiar.
 */
export function stripHeavyParts<M extends UIMessage>(messages: M[], keepLastFiles: boolean): M[] {
  const keepIndex = keepLastFiles ? lastUserIndex(messages) : -1;
  return messages.map((message, index) => {
    const parts = message.parts.map((part) => {
      if (part.type === "file") return index === keepIndex ? part : { type: "text" as const, text: IMAGE_PLACEHOLDER };
      if (part.type === "tool-generuj_obraz" && "output" in part && part.output && typeof part.output === "object") {
        const output = part.output as { obraz?: unknown };
        if (output.obraz) return { ...part, output: { ...output, obraz: null } };
      }
      return part;
    });
    return { ...message, parts } as M;
  });
}
