"""USTAWIENIA AGENTA - modele i limity backendu.

Odpowiednik pliku web/agent/config.ts z wersji web (te same wartości domyślne).
Nazwę aplikacji, teksty landingu, powitanie i podpowiedzi pokazuje interfejs,
więc zmieniasz je w web/agent/config.ts.
"""

import os


def _positive_int(name: str, default: int) -> int:
    try:
        value = int(os.getenv(name, ""))
    except ValueError:
        return default
    return value if value > 0 else default


MODEL_ID = os.getenv("OPENROUTER_MODEL") or "openai/gpt-6-luna"
"""Model do rozmowy (OpenRouter). Musi obsługiwać narzędzia (tool calling), a do zdjęć: obrazy na wejściu."""

EMBEDDING_MODEL_ID = os.getenv("OPENROUTER_EMBEDDING_MODEL") or "openai/text-embedding-3-small"
"""Model embeddingów do bazy wiedzy. Zwraca 1536 liczb (tyle ma kolumna w supabase/schema.sql)."""

IMAGE_MODEL_ID = os.getenv("OPENROUTER_IMAGE_MODEL") or "google/gemini-3.1-flash-image-preview"
"""Model do generowania obrazów (narzędzie generuj_obraz)."""

MAX_STEPS = 6
"""Najwyżej tyle wywołań modelu na jedną odpowiedź agenta."""

MAX_MESSAGE_CHARS = 4000
"""Najdłuższa wiadomość od użytkownika, w znakach."""

MAX_CHAT_MESSAGES = 60
"""Najwięcej wiadomości w jednej rozmowie."""

MAX_CHAT_CHARS = 60_000
"""Największy rozmiar całej rozmowy w jednym zapytaniu (JSON, bez zdjęć z ostatniej wiadomości)."""

MAX_PHOTOS = 3
"""Najwięcej zdjęć w jednej wiadomości."""

MAX_PHOTOS_CHARS = 3_000_000
"""Wszystkie zdjęcia z jednej wiadomości razem (adresy data:, w znakach; ok. 2 MB plików).
Vercel przyjmuje zapytanie do 4,5 MB, a oprócz zdjęć idzie w nim rozmowa (MAX_CHAT_CHARS).
Przeglądarka zmniejsza zdjęcia przed wysłaniem (web/lib/photos.ts)."""

MAX_IMAGES_PER_REPLY = 2
"""Najwięcej wygenerowanych obrazów w jednej odpowiedzi agenta (każdy obraz kosztuje)."""

MAX_PROFILE_FACTS = 20
"""Najwięcej faktów w profilu użytkownika: profil trafia do instrukcji przy każdym kroku agenta."""

MAX_TOKENS_PER_REPLY = _positive_int("MAX_TOKENS_PER_REPLY", 20_000)
"""Próg tokenów na jedną odpowiedź agenta (suma wszystkich kroków). Po przekroczeniu agent robi jeszcze
jeden krok bez narzędzi (agent.py: must_answer_now), żeby odpowiedzieć tekstem, a ten krok wysyła modelowi
całą rozmowę jeszcze raz: jedna odpowiedź może więc kosztować mniej więcej dwa razy tyle."""

MAX_WEB_SEARCHES_PER_REPLY = _positive_int("MAX_WEB_SEARCHES_PER_REPLY", 3)
"""Najwięcej wyszukań w internecie na jedną odpowiedź agenta i na jedną misję. Każde wyszukanie kosztuje
poza tokenami (OpenRouter, ok. 0,007 USD w wyszukiwarce Exa). Dwa bezpieczniki: max_uses w samym narzędziu
(na jedno wywołanie modelu) i licznik searches_used (research.py): po wyczerpaniu model pracuje dalej,
ale bez wyszukiwarki."""

RATE_LIMIT_PER_HOUR = _positive_int("RATE_LIMIT_PER_HOUR", 50)
"""Limit wywołań modelu (odpowiedzi, misje, podsumowania, obrazy; bez embeddingów) na godzinę na osobę (lekcja 10)."""

DAILY_TOKEN_LIMIT = _positive_int("DAILY_TOKEN_LIMIT", 10_000)
"""Limit tokenów na dzień na osobę, od północy czasu polskiego (lekcja 10)."""

DAILY_ALERT_RATIO = 0.8
"""Od jakiego zużycia limitu dziennego panel admina pokazuje ostrzeżenie (lekcja 10)."""

TIME_ZONE = "Europe/Warsaw"
"""Strefa czasowa: daty w narzędziach, briefing i początek doby dla limitu dziennego."""

BRIEFING_CITY = "Warszawa"
BRIEFING_CURRENCIES = ["EUR", "USD"]
"""Briefing poranny (lekcja 9): miasto i waluty."""
