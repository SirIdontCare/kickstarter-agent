// ============================================================
// USTAWIENIA AGENTA I APLIKACJI — tu zmieniasz nazwę, teksty, modele i limity.
// Kim jest agent i jak się zachowuje: agent/instructions.ts.
// Narzędzia agenta: agent/tools.ts. Misje: agent/missions.ts.
// ============================================================

/** Nazwa aplikacji: nagłówek, karta przeglądarki, landing, podgląd linku. */
export const APP_NAME = "Asystent Pro";

/** Jedno zdanie: co aplikacja robi i dla kogo (landing, podgląd linku). */
export const APP_TAGLINE = "Agent AI dla małej firmy: odpowiada klientom, szuka w internecie i pilnuje Twoich spraw.";

/** Trzy rzeczy, które potrafi agent: landing. Opisuj tylko funkcje, które naprawdę są w aplikacji. */
export const APP_FEATURES = [
  { tytul: "Misje od A do Z", opis: "Raport ze źródłami, porównanie trzech firm i posortowana poczta ze szkicami odpowiedzi." },
  { tytul: "Wiedza o Twojej firmie", opis: "Odpowiada na podstawie Twoich dokumentów i podaje, skąd wziął odpowiedź." },
  { tytul: "Prawdziwe dane", opis: "Pogoda, kursy NBP, święta, Wikipedia i wyszukiwanie w internecie zamiast zgadywania." },
];

/** Przykład na landingu: prawdziwe pytanie i odpowiedź z Twojej aplikacji (bez wywoływania modelu). */
export const LANDING_EXAMPLE = {
  pytanie: "Ile euro dostanę za 1500 zł?",
  odpowiedz:
    "Według średniego kursu NBP z dzisiaj 1 EUR kosztuje 4,27 zł, więc za 1500 zł dostaniesz około 351,29 EUR. " +
    "W kantorze kurs będzie trochę gorszy.",
};

/** Pierwsza wiadomość w pustej rozmowie. */
export const WELCOME = "Cześć! Sprawdzę pogodę i kursy, poszukam w internecie, zapiszę notatkę albo odpowiem z bazy wiedzy firmy.";

/** Podpowiedzi pod polem wiadomości w pustej rozmowie (kliknięcie wysyła tekst). */
export const SUGGESTIONS = [
  "Ile euro dostanę za 1500 zł?",
  "Jaka będzie jutro pogoda w Gdańsku?",
  "Zapisz notatkę: zadzwonić do księgowej w piątek",
];

/**
 * Model do rozmowy (OpenRouter). Musi obsługiwać wywoływanie narzędzi (tool calling),
 * a do zdjęć w czacie także obrazy na wejściu.
 */
export const MODEL_ID = process.env.OPENROUTER_MODEL || "openai/gpt-6-luna";

/** Model embeddingów do bazy wiedzy. Zwraca 1536 liczb (tyle ma kolumna w supabase/schema.sql). */
export const EMBEDDING_MODEL_ID = process.env.OPENROUTER_EMBEDDING_MODEL || "openai/text-embedding-3-small";

/** Model do generowania obrazów (narzędzie generuj_obraz). */
export const IMAGE_MODEL_ID = process.env.OPENROUTER_IMAGE_MODEL || "google/gemini-3.1-flash-image-preview";

/** Najwyżej tyle kroków (wywołań modelu) na jedną odpowiedź agenta. */
export const MAX_STEPS = 6;

/** Najdłuższa wiadomość od użytkownika, w znakach. */
export const MAX_MESSAGE_CHARS = 4000;

/** Najwięcej wiadomości w jednej rozmowie. Dłuższa rozmowa kosztuje coraz więcej tokenów. */
export const MAX_CHAT_MESSAGES = 60;

/**
 * Największy rozmiar całej rozmowy w jednym zapytaniu, w znakach (JSON, bez zdjęcia z ostatniej wiadomości).
 * Rozmowę przysyła przeglądarka, więc bez tej granicy ktoś mógłby dokleić ogromną "historię".
 */
export const MAX_CHAT_CHARS = 60_000;

/** Najwięcej zdjęć w jednej wiadomości. */
export const MAX_PHOTOS = 3;

/**
 * Wszystkie zdjęcia z jednej wiadomości razem (adresy data:, w znakach; ok. 2 MB plików).
 * Vercel przyjmuje zapytanie do 4,5 MB, a oprócz zdjęć idzie w nim rozmowa (MAX_CHAT_CHARS).
 * Przeglądarka zmniejsza zdjęcia przed wysłaniem (najdłuższy bok PHOTO_MAX_SIDE), więc zwykle
 * jedno zdjęcie ma 200-500 kB.
 */
export const MAX_PHOTOS_CHARS = 3_000_000;

/** Najdłuższy bok zdjęcia po zmniejszeniu w przeglądarce, w pikselach (modelowi to wystarcza). */
export const PHOTO_MAX_SIDE = 1600;

/** Najwięcej wygenerowanych obrazów w jednej odpowiedzi agenta (każdy obraz kosztuje). */
export const MAX_IMAGES_PER_REPLY = 2;

/** Najwięcej faktów w profilu użytkownika: profil trafia do instrukcji przy każdym kroku agenta. */
export const MAX_PROFILE_FACTS = 20;

/**
 * Próg tokenów na jedną odpowiedź agenta (suma wszystkich kroków). Po przekroczeniu agent robi
 * jeszcze jeden krok bez narzędzi (agent.ts: mustAnswerNow), żeby odpowiedzieć tekstem, a ten krok
 * wysyła modelowi całą rozmowę jeszcze raz: jedna odpowiedź może więc kosztować mniej więcej
 * dwa razy tyle. Limit dzienny sprawdzamy PRZED odpowiedzią, więc tyle najwyżej jedna odpowiedź
 * może go przekroczyć.
 */
export const MAX_TOKENS_PER_REPLY = positiveInt(process.env.MAX_TOKENS_PER_REPLY, 20_000);

/** Limit wywołań modelu (odpowiedzi, misje, podsumowania, obrazy; bez embeddingów) na godzinę na osobę (lekcja 10). */
export const RATE_LIMIT_PER_HOUR = positiveInt(process.env.RATE_LIMIT_PER_HOUR, 50);

/** Limit tokenów na dzień na osobę, liczony od północy czasu polskiego (lekcja 10). */
export const DAILY_TOKEN_LIMIT = positiveInt(process.env.DAILY_TOKEN_LIMIT, 10_000);

/** Od jakiego zużycia limitu dziennego panel admina pokazuje ostrzeżenie (lekcja 10). */
export const DAILY_ALERT_RATIO = 0.8;

/** Strefa czasowa: daty w narzędziach, briefing i początek doby dla limitu dziennego. */
export const TIME_ZONE = "Europe/Warsaw";

/** Briefing poranny (lekcja 9): miasto i waluty. */
export const BRIEFING_CITY = "Warszawa";
export const BRIEFING_CURRENCIES = ["EUR", "USD"];

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
