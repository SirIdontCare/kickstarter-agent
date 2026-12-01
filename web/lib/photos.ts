import type { FileUIPart } from "ai";
import { MAX_PHOTOS, MAX_PHOTOS_CHARS, PHOTO_MAX_SIDE } from "@/agent/config";

// ============================================================
// ZDJĘCIA W CZACIE. Przeglądarka zmniejsza zdjęcie, zanim je wyśle (zdjęcie z telefonu
// ma kilka MB, a Vercel przyjmuje zapytanie do 4,5 MB). Serwer i tak sprawdza typ
// i łączny rozmiar (lib/http.ts), bo zapytanie można wysłać z pominięciem tej strony.
// ============================================================

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const PHOTOS_TOO_BIG = "Zdjęcia są za duże (razem najwyżej ok. 2 MB). Wyślij mniej zdjęć albo mniejsze.";

/** Mniejsze zdjęcia wysyłamy bez zmian (zrzut ekranu w PNG ma wtedy ostrzejszy tekst). */
const KEEP_ORIGINAL_BYTES = 400_000;

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Zdjęcie jako część wiadomości: zmniejszone do PHOTO_MAX_SIDE na dłuższym boku, w formacie JPEG. */
async function preparePhoto(file: File): Promise<FileUIPart> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= KEEP_ORIGINAL_BYTES) {
      return { type: "file", mediaType: file.type, filename: file.name, url: await readAsDataUrl(file) };
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Przeglądarka nie udostępnia rysowania (canvas).");
    context.fillStyle = "#ffffff"; // przezroczyste tło PNG byłoby w JPEG czarne
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { type: "file", mediaType: "image/jpeg", filename: file.name, url: canvas.toDataURL("image/jpeg", 0.85) };
  } finally {
    bitmap.close();
  }
}

export type PreparedPhotos = { ok: true; files: FileUIPart[] } | { ok: false; error: string };

/** Zdjęcia wybrane przyciskiem 📎, gotowe do wysłania, albo komunikat, czemu nie. */
export async function preparePhotos(list: FileList | File[]): Promise<PreparedPhotos> {
  const files = [...list];
  if (files.length > MAX_PHOTOS) return { ok: false, error: `Najwyżej ${MAX_PHOTOS} zdjęcia w jednej wiadomości.` };
  const prepared: FileUIPart[] = [];
  for (const file of files) {
    if (!PHOTO_TYPES.includes(file.type)) return { ok: false, error: "Można dodać tylko zdjęcie jpg, png albo webp." };
    try {
      prepared.push(await preparePhoto(file));
    } catch {
      return { ok: false, error: "Nie udało się odczytać zdjęcia. Spróbuj innego pliku." };
    }
  }
  if (prepared.reduce((sum, file) => sum + file.url.length, 0) > MAX_PHOTOS_CHARS) return { ok: false, error: PHOTOS_TOO_BIG };
  return { ok: true, files: prepared };
}
