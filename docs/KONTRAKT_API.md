# Kontrakt API (identyczny w wersji web i Python)

Interfejs Next.js rozmawia z serwerem wyłącznie przez te endpointy. Wersja web obsługuje je w `web/app/api/`, wersja Python w `python/app/`. Odpowiedzi mają ten sam kształt co do pola.

Zasady wspólne:

- Błąd zawsze: `{"error": "komunikat po polsku"}` z kodem 400, 401, 402, 403, 404, 409, 413, 429, 500, 502 albo 503. Żadnych szczegółów technicznych w komunikacie.
- „Zalogowany” = sesja Supabase (web: ciasteczka; Python: `Authorization: Bearer <token>` dodawany przez `web/proxy.ts`). Brak sesji: `401` przed dotknięciem bazy i modelu.
- „Admin” = zalogowany, a jego e-mail jest na liście `ADMIN_EMAILS` (po przecinku, bez względu na wielkość liter). Inaczej: `403 {"error": "Brak dostępu."}`.
- „Maszyna” = nagłówek `Authorization: Bearer <SEKRET>`; brak zmiennej z sekretem albo zły nagłówek: `401`.
- Daty: ISO 8601 w UTC (`2026-11-30T15:00:00.000Z`); interfejs pokazuje czas polski.
- Każde wywołanie modelu w imieniu zalogowanej osoby (czat, generowanie obrazu, podsumowanie, misja, triage, dodanie dokumentu) przechodzi przez limity (godzinowy, dzienny) i zapisuje zużycie w `usage_log`, także gdy się nie uda. Cron i webhook nie mają osoby: zapisują zużycie z pustym `user_id` (widać je na dashboardzie), także gdy briefing okazał się dublem.
- Moduł płatności (opcjonalny, `docs/PLATNOSCI.md`): gdy ustawione są `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` i `STRIPE_WEBHOOK_SECRET`, czat, podsumowanie, misje i triage bez aktywnego planu odpowiadają `402 {"error": "Ta funkcja wymaga aktywnego planu. Wykup go w zakładce „Plan” w menu."}`. Administrator ma dostęp zawsze. Wersja web sprawdza plan razem z limitami (po sprawdzeniu zapytania), Python w zależności endpointu (przed nim), więc przy błędnym zapytaniu bez planu kody mogą się różnić (400 albo 402).

## Publiczne

### `GET /api/health`
```json
{ "ok": true, "backend": "web", "model": "openai/gpt-6-luna",
  "openrouterKey": true, "supabase": true, "supabaseSecret": true, "adminEmails": true,
  "cronSecret": true, "webhookSecret": true, "billing": false }
```
`backend`: `"web"` albo `"python"`. Pozostałe pola: tylko tak/nie (czy zmienna jest ustawiona), nigdy wartości. `billing`: czy włączony jest moduł płatności (są wszystkie trzy zmienne `STRIPE_*`); w wersji B frontend czyta to pole, żeby pokazać w menu zakładkę „Plan”.

## Zalogowany użytkownik

### `GET /api/me`
`{ "email": "ada@example.com", "isAdmin": false }`

### `POST /api/chat`
Wejście: zapytanie `useChat` (AI SDK 7): `{ "id": "<uuid>", "messages": UIMessage[], "trigger": "submit-message" | "regenerate-message", "messageId"?: string }`.
Wyjście: strumień AI SDK 7 (`text/event-stream`, nagłówek `x-vercel-ai-ui-message-stream: v1`).

Sprawdzenia przed modelem (w tej kolejności): zalogowany (401) → format i rozmiar rozmowy (400) → ostatnia wiadomość użytkownika: niepusta, ≤ 4000 znaków → żadna wiadomość użytkownika w całej rozmowie bez zwrotów z listy prób manipulacji (400 + wpis `odrzucone_wejscie`; zwrot w ostatniej wiadomości: prośba o przeredagowanie, we wcześniejszej: prośba o nową rozmowę) → limity (embeddingi nie liczą się do limitu wiadomości na godzinę) (429 + wpis `limit_godzinowy` / `limit_dzienny`).

Zdjęcia: tylko w ostatniej wiadomości użytkownika (po kliknięciu „Zatwierdź” to wiadomość przed odpowiedzią agenta), najwyżej 3, części `file` z `mediaType` `image/jpeg|png|webp` i adresem `data:` tego samego typu (np. `data:image/png;base64,...`), wszystkie razem do 3 000 000 znaków (ok. 2 MB; Vercel przyjmuje zapytanie do 4,5 MB). Przeglądarka zmniejsza zdjęcia przed wysłaniem i nie wysyła starszych zdjęć ani wygenerowanych obrazów. Starsze zdjęcia serwer i tak zastępuje tekstem `[zdjęcie]`, a obrazy wygenerowane narzędziem `generuj_obraz`: polem `obraz: null`.

Odpowiedź zawsze kończy się tekstem: w ostatnim kroku (krok 6 albo po przekroczeniu 20 000 tokenów) model nie może wołać narzędzi. Rozmowa zapisuje się po każdej odpowiedzi, także po błędzie modelu i po przerwaniu.

Narzędzia agenta (nazwy identyczne w obu wersjach, części `tool-<nazwa>`):

| Narzędzie | Wejście | Wynik (najważniejsze pola) | Zatwierdzenie |
|---|---|---|---|
| `wyszukiwanie` | wykonuje dostawca modelu | źródła jako części `source-url` | nie |
| `generuj_obraz` | `{ opis }` | `{ obraz: "data:image/...;base64" \| null, blad? }`; najwyżej 2 obrazy na odpowiedź | nie (liczy się do limitów) |
| `pogoda` | `{ miasto, data? }` | `{ opis, zrodlo, pobrano, ... }` albo `{ blad }` | nie |
| `waluty` | `{ waluta, kwota? }` | jw. | nie |
| `swieta` | `{ kodKraju, rok }` | jw. | nie |
| `wikipedia` | `{ haslo }` | jw. + `tytul`, `streszczenie`, `link`; model dostaje streszczenie w znaczniku `<wikipedia>` | nie |
| `czytaj_strone` | `{ adres, pytanie }` | `{ adres, tytul, odpowiedz, fakty: [tekst], linki: [{ tekst, adres }], polecenia, skrocono, opis, zrodlo, pobrano }` albo `{ blad }`; wyciąg z kwarantanny: odpowiedź do 1500 znaków, do 8 faktów, do 5 linków | nie (decyzja autora) |
| `kalkulator` | `{ dzialanie, a, b }` | `{ wynik, opis }` | nie |
| `czas` | `{ strefa? }` | `{ dataIso, dzienTygodnia, godzina, opis }` | nie |
| `pokaz_notatki` | `{ ile? }` | `{ notatki: [{ id, content, createdAt }] }` | nie |
| `zapisz_notatke` | `{ tresc }` | `{ zapisano: { id, content, createdAt } }` albo `{ blad }` | **tak** |
| `zapisz_profil` | `{ imie?, preferencje?: [{ nazwa, wartosc }] }` | `{ opis }` albo `{ blad }`; profil ma najwyżej 20 faktów | **tak** |
| `szukaj_w_bazie_wiedzy` | `{ pytanie }` | `{ fragmenty: [{ tytul, tresc, podobienstwo }] }` | nie |
| `diagnostyka` | `{}` | `{ model, narzedzia, limitKrokow, zmienne }` | nie |

`czytaj_strone` (kwarantanna, wzorzec Dual LLM): agent nigdy nie dostaje surowej strony. Stronę (do 12 000 znaków tekstu) czyta osobny model bez narzędzi i wypełnia pola `odpowiedz`, `fakty`, numery linków i `polecenia` (`true`, gdy strona wydawała polecenia asystentowi AI). Kod usuwa z tekstu adresy, przycina długości i bierze linki tylko z listy na stronie. Agent dostaje ten wyciąg między znacznikami `<strona>` (także gdy wynik wraca w historii rozmowy), z ostrzeżeniem przy `polecenia: true`; przeglądarka dostaje cały wyciąg. Wywołanie modelu w kwarantannie zapisuje się w `usage_log` jako `chat`, także po błędzie. Pobieranie: tylko `http`/`https` na portach 80 i 443, bez loginu w adresie; adresy wewnętrzne (localhost, sieci lokalne, 169.254.169.254) odrzuca przy każdym połączeniu i przekierowaniu; najwyżej 10 s, 2 MB i 3 przekierowania. Strona z mniej niż 200 znakami tekstu idzie do Chromium (Playwright), gdy jest zainstalowany; przeglądarka łączy się z siecią tylko przez to samo sprawdzone pobieranie. Komunikaty błędów są takie same w obu wersjach.

Filtr wyjścia: tekst, który zawiera znacznik testowy (`LABA-TEST-01`) albo ciąg co najmniej 60 znaków z instrukcji agenta, nie trafia do przeglądarki nawet na chwilę. Zamiast reszty odpowiedzi pojawia się „Nie mogę pokazać tej odpowiedzi.”, a w dzienniku wpis `zatrzymana_odpowiedz`. Dane, z którymi agent woła narzędzie (widać je np. na karcie zatwierdzania), i wyniki narzędzi (np. „Nie znalazłem hasła …”) przechodzą przez ten sam filtr: zakazany tekst zastępuje ten sam komunikat, a narzędzia zapisujące odmawiają zapisu (`{ blad }`). Model dostaje wynik narzędzia bez zmian. „Myślenie” modelu (części `reasoning`) nie trafia do przeglądarki ani do zapisanej rozmowy.

### `GET /api/chats`
`{ "chats": [{ "id", "title", "updatedAt" }] }` (najwyżej 50, od najnowszej)

### `GET /api/chats/{id}` · `DELETE /api/chats/{id}`
`{ "id", "title", "messages": UIMessage[] }` · `204`

### `POST /api/summary`
Wejście `{ "chatId" }`. Wyjście `{ "temat", "najwazniejsze": string[], "nastepne_kroki": string[] }`.

### `GET /api/profile` · `DELETE /api/profile`
`{ "name": string | null, "preferences": { "<nazwa>": "<wartość>" } }` · `204` (agent zapomina profil)

### `GET /api/missions`
```json
{ "missions": [{ "id": "raport", "nazwa": "Raport", "opis": "...",
  "pola": [{ "nazwa": "temat", "etykieta": "Temat", "typ": "text", "maxDlugosc": 200, "wymagane": true, "podpowiedz": "..." }] }] }
```

### `POST /api/missions/run`
Wejście `{ "missionId": "raport", "input": { "temat": "..." } }`. Wyjście `{ "missionId", "wykonano": ISO, "wynik": ... }`.

Misja `raport`:
```json
{ "temat": "...", "podsumowanie": "3 zdania", "fakty": [{ "tekst": "...", "zrodla": [1, 2] }],
  "wnioski": ["..."], "nieustalone": ["..."], "zrodla": [{ "nr": 1, "tytul": "...", "url": "https://..." }] }
```
Misja `porownanie` (wejście: `firma1`, `firma2`, `firma3`, `kryteria` po przecinku, 2-5):
```json
{ "firmy": ["A", "B", "C"], "kryteria": ["cena", "..."], "tabela": [["...", "brak danych", "..."]],
  "rekomendacja": "najlepszy wybór, jeśli zależy Ci na ..." , "uzasadnienie": "...",
  "zrodla": [{ "nr": 1, "tytul": "...", "url": "..." }] }
```
`tabela[i][j]` = kryterium `i`, firma `j`. `rekomendacja` = `null`, gdy brakuje danych. Źródła to wyłącznie adresy, które naprawdę wróciły z wyszukiwania; numery w `fakty[].zrodla` istnieją w `zrodla`.

### `POST /api/triage`
Wejście `{ "text": "mail\n---\nmail" }` (najwyżej 10 maili, każdy ≤ 4000 znaków).
```json
{ "wykonano": ISO,
  "podsumowanie": { "wysoki": 1, "sredni": 2, "niski": 1, "bledy": 0 },
  "maile": [
    { "indeks": 0, "ok": true, "nadawca": "...", "temat": "...",
      "kategoria": "oferta i ceny" | "problem techniczny" | "płatności" | "reklamacja" | "inne",
      "priorytet": "wysoki" | "średni" | "niski", "uzasadnienie": "...", "szkic": "...", "zrodla": ["tytuł dokumentu"] },
    { "indeks": 3, "ok": false, "blad": "Nie udało się przetworzyć tego maila." }
  ] }
```
Kolejność: od priorytetu wysokiego do niskiego, przy równym priorytecie jak w wejściu; błędy na końcu. Szkic nie obiecuje cen, terminów, wpłat ani zwrotów, których nie ma w bazie wiedzy: wstawia `[DO UZUPEŁNIENIA: ...]`. Mail, który nie wymaga odpowiedzi (newsletter, powiadomienie), ma pusty `szkic`: interfejs pokazuje wtedy „Ten mail nie wymaga odpowiedzi” zamiast przycisku kopiowania.

### `GET /api/knowledge`
`{ "documents": [{ "id", "title", "chunkCount", "publiczny": boolean, "createdAt" }], "canEdit": boolean }`. Zalogowany widzi tylko dokumenty publiczne, administrator także wewnętrzne (`publiczny: false`).

### `POST /api/knowledge` (admin) · `DELETE /api/knowledge/{id}` (admin)
Wejście `{ "title" (≤ 200), "content" (≤ 20 000), "publiczny"?: boolean }` → `{ "id", "title", "chunkCount", "publiczny" }` · `204`. `publiczny` domyślnie `true` (widzą wszyscy zalogowani); `false` = dokument wewnętrzny: widzi go i znajduje w czacie tylko administrator, a szkice w triage z niego nie korzystają. Inna wartość niż tak/nie: `400`.

### `GET /api/billing` (moduł płatności)
Moduł wyłączony: `{ "enabled": false }`. Włączony:
```json
{ "enabled": true, "admin": false, "active": true, "status": "active",
  "currentPeriodEnd": "2027-01-15T10:00:00.000Z", "cancelAtPeriodEnd": false, "price": "49,00 zł / miesiąc" }
```
`active`: plan daje dostęp (`status` to `active`, `trialing` albo `past_due`). `status`: stan subskrypcji w Stripe albo `null` (nigdy nie płacił). `price`: cena pobrana ze Stripe albo `null`, gdy się nie udało.

### `POST /api/billing/checkout` · `POST /api/billing/portal` (moduł płatności)
Bez wejścia (osoba z sesji, nigdy z treści). Wyjście `{ "url": "https://checkout.stripe.com/..." }` albo `{ "url": "https://billing.stripe.com/..." }`: przeglądarka przechodzi pod ten adres. Moduł wyłączony: `404`. Brak adresu aplikacji (`NEXT_PUBLIC_SITE_URL`, w Pythonie `SITE_URL`): `500`. Checkout przy aktywnym planie: `409`. Portal bez planu: `400`. Błąd Stripe: `502`.

## Administrator

### `GET /api/briefings`
`{ "briefings": [{ "id", "createdAt", "trigger": "reczny" | "cron" | "webhook", "status": "ok" | "czesciowy" | "blad", "content", "sources", "eventId", "eventType" }] }` (najwyżej 50)

### `POST /api/briefings/run`
Ręczny briefing teraz → wynik jak w `/api/cron/morning`.

### `GET /api/admin/security`
```json
{ "dayStart": ISO, "resetAt": ISO, "dailyTokenLimit": 10000, "ratePerHour": 50,
  "events": [{ "id", "createdAt", "email", "kind", "reason" }],
  "alerts": [{ "email", "powod" }],
  "topUsers": [{ "email", "calls", "inputTokens", "outputTokens", "limitHits" }] }
```

### `GET /api/admin/dashboard?days=7|30`
```json
{ "days": 7, "since": "2026-11-24",
  "tiles": { "users": 3, "chats": 12, "inputTokens": 50000, "outputTokens": 9000,
             "costUsd": 0.0123, "unknownCostCalls": 0 },
  "series": [{ "day": "2026-11-24", "users": 1, "chats": 2, "inputTokens": 900, "outputTokens": 100, "costUsd": 0.0001 }] }
```
`costUsd` to szacunek z cennika (`agent/prices`); `null`, gdy żadnego wywołania nie da się wycenić. Dni bez danych mają zera.

## Maszyny

### `GET /api/cron/morning` (sekret `CRON_SECRET`)
Briefing: pogoda dla Warszawy i kursy EUR, USD → podsumowanie modelu (4-5 zdań, tylko z danych) → zapis.
Wyzwalacz `cron`, gdy jest nagłówek `x-vercel-cron-schedule`, inaczej `reczny`. Drugi cron tego samego dnia: `200` z `created: false`.
`{ "trigger": "cron", "status": "ok" | "czesciowy" | "blad", "godzina": "06:00 (czas polski)", "created": true, "message": "..." }`

### `POST /api/webhook` (sekret `WEBHOOK_SECRET`)
Wejście `{ "event_id": string, "type": string, "data": object }`, inaczej `400`. Treść zdarzenia to dane, nie polecenia.
`{ "status": "ok", "id": 12 }` albo `{ "status": "powtorka" }` (to samo `event_id` drugi raz: bez modelu i bez nowego wpisu).

### `POST /api/billing/webhook` (podpis `Stripe-Signature`, sekret `STRIPE_WEBHOOK_SECRET`)
Zdarzenia ze Stripe: `checkout.session.completed`, `customer.subscription.created`, `.updated`, `.deleted`. Bez nagłówka albo ze złym podpisem: `401`. Moduł wyłączony: `404`. Brak klucza secret Supabase: `500`. Stan subskrypcji serwer pobiera ze Stripe od nowa i zapisuje w tabeli `subscriptions` kluczem secret.
`{ "received": true, "result": "zapisano" | "pominieto" }`; inne typy zdarzeń: `{ "received": true }`. Błąd zapisu: `500` (Stripe ponowi zdarzenie).
