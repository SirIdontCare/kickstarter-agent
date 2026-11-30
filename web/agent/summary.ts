import { Output, generateText, type LanguageModel, type UIMessage } from "ai";
import { z } from "zod";
import { chatModel } from "./model";

// ============================================================
// TYPOWANY WYNIK: podsumowanie rozmowy.
// Zamiast swobodnego tekstu model zwraca obiekt w kształcie summarySchema.
// Ten sam wzór przyda się wszędzie, gdzie odpowiedź trafia dalej do kodu:
// wyciągnięcie zamówienia z maila, ocena zgłoszenia, dane do tabeli.
// W Pythonie to samo robi model Pydantic: python/app/agent/summary.py.
// ============================================================

export const summarySchema = z.object({
  temat: z.string().min(1).max(120).describe("Temat rozmowy w kilku słowach"),
  najwazniejsze: z.array(z.string()).max(5).describe("Najważniejsze ustalenia, najwyżej 5 krótkich punktów"),
  nastepne_kroki: z.array(z.string()).max(5).describe("Co użytkownik może zrobić dalej, najwyżej 5 punktów"),
});

export type Summary = z.infer<typeof summarySchema>;

const SUMMARY_INSTRUCTIONS =
  "Podsumowujesz rozmowę użytkownika z asystentem. Piszesz po polsku, krótko. " +
  "Opierasz się wyłącznie na treści rozmowy. Gdy czegoś w niej nie ma, zostawiasz pustą listę.";

/** Najwięcej znaków rozmowy wysyłanych do podsumowania (ostatnie, najnowsze). */
const MAX_TRANSCRIPT_CHARS = 12_000;

/** Rozmowa jako zwykły tekst: tylko treść wiadomości, bez danych narzędzi. */
export function transcriptOf(messages: UIMessage[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    const text = message.parts
      .map((part) => (part.type === "text" ? part.text.trim() : ""))
      .filter(Boolean)
      .join("\n");
    if (!text) continue;
    lines.push(`${message.role === "user" ? "Użytkownik" : "Asystent"}: ${text}`);
  }
  return lines.join("\n\n").slice(-MAX_TRANSCRIPT_CHARS);
}

export async function summarize(transcript: string, model: LanguageModel = chatModel()) {
  const { output, usage } = await generateText({
    model,
    instructions: SUMMARY_INSTRUCTIONS,
    prompt: transcript,
    output: Output.object({ schema: summarySchema }),
  });
  // Sprawdzamy wynik jeszcze raz: modelowi nie ufamy na słowo.
  return { summary: summarySchema.parse(output), usage };
}
