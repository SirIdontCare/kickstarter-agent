import type { UIMessage } from "ai";

// ============================================================
// LEKKIE WIADOMOŚCI: zdjęcia i wygenerowane obrazy to setki kilobajtów,
// więc w historii rozmowy ich nie trzymamy.
// ============================================================

export const IMAGE_PLACEHOLDER = "[zdjęcie]";

/**
 * Lżejsza rozmowa: zdjęcia zastępujemy tekstem „[zdjęcie]”, a wygenerowane obrazy polem obraz: null.
 * Zdjęcia z ostatniej wiadomości zostają, gdy keepLastFiles = true (model ma je zobaczyć).
 * Tak trzymamy rozmowy w bazie (lib/chats.ts) i tak liczymy ich rozmiar.
 */
export function stripHeavyParts<M extends UIMessage>(messages: M[], keepLastFiles: boolean): M[] {
  return messages.map((message, index) => {
    const keepFiles = keepLastFiles && index === messages.length - 1 && message.role === "user";
    const parts = message.parts.map((part) => {
      if (part.type === "file") return keepFiles ? part : { type: "text" as const, text: IMAGE_PLACEHOLDER };
      if (part.type === "tool-generuj_obraz" && "output" in part && part.output && typeof part.output === "object") {
        const output = part.output as { obraz?: unknown };
        if (output.obraz) return { ...part, output: { ...output, obraz: null } };
      }
      return part;
    });
    return { ...message, parts } as M;
  });
}
