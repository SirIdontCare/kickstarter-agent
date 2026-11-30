import { generateImage, type ImageModel } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { IMAGE_MODEL_ID } from "@/agent/config";
import type { ImageGenerator } from "@/agent/tools";
import { imageModel } from "@/agent/model";
import { logUsage } from "./limits";

// ============================================================
// GENEROWANIE OBRAZÓW (lekcja 3) przez model obrazów w OpenRouter.
// Obraz wraca jako adres data:image/...;base64 i trafia do przeglądarki.
// W historii rozmowy go nie zapisujemy (lib/chats.ts), bo to setki kilobajtów.
// Każde wywołanie trafia do usage_log (rodzaj "image"), więc liczy się do limitu
// godzinowego i jest widoczne na dashboardzie, także gdy się nie uda.
// ============================================================

export function openRouterImages(db: SupabaseClient, model?: ImageModel): ImageGenerator {
  return {
    async generate(prompt) {
      let usage = { inputTokens: 0, outputTokens: 0 };
      try {
        const result = await generateImage({ model: model ?? imageModel(), prompt });
        usage = { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 };
        return { obraz: `data:${result.image.mediaType};base64,${result.image.base64}` };
      } catch (error) {
        console.error("Nie udało się wygenerować obrazu:", error);
        return { obraz: null, blad: "Nie udało się wygenerować obrazu. Model obrazów może być teraz niedostępny." };
      } finally {
        await logUsage(db, { kind: "image", model: IMAGE_MODEL_ID, ...usage }).catch((error) =>
          console.error("Nie udało się zapisać zużycia (obraz):", error),
        );
      }
    },
  };
}

/** Generator do testów: zwraca maleńki obrazek bez łączenia się z modelem. */
export const fakeImages: ImageGenerator = {
  async generate() {
    return { obraz: "data:image/png;base64,iVBORw0KGgo=" };
  },
};
