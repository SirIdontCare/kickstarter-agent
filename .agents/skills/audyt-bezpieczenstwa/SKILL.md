---
name: audyt-bezpieczenstwa
description: Asystent cyberbezpieczeństwa dla aplikacji zbudowanej na agencie z kursu (ten projekt). Robi model zagrożeń, sprawdza sekrety, logowanie i dostęp do endpointów, reguły RLS w Supabase, narzędzia agenta (zatwierdzanie, prompt injection, wyciek danych, SSRF), limity kosztów, zależności i ustawienia wdrożenia; dopisuje przypadki ataku do ewaluacji, zapisuje raport w docs/AUDYT.md i proponuje poprawki z testami. Użyj przed wdrożeniem, po dodaniu narzędzia, tabeli albo integracji, gdy ktoś pyta „czy moja aplikacja jest bezpieczna”, „zrób audyt”, „sprawdź bezpieczeństwo”, „czy da się to zhakować”.
---

# Audyt bezpieczeństwa aplikacji z agentem

Sprawdzasz aplikację autora tak, jak sprawdzałby ją ktoś, kto chce ją wykorzystać: żeby czytać cudze dane, wydać cudze pieniądze na model albo zmusić agenta do czegoś, czego nie powinien robić. Autor nie musi być programistą: każde znalezisko opisujesz jednym zdaniem „co może zrobić atakujący” i jednym „co z tym zrobić”. Zasady projektu: `AGENTS.md` (sekcja „Bezpieczeństwo”), architektura: `docs/ARCHITEKTURA.md`.

## Zasady pracy (nie łam ich)

- **Tylko własna aplikacja autora**: lokalnie (`localhost`) albo jego wdrożenie, za jego zgodą. Nie sprawdzasz cudzych stron i serwerów.
- **Nie czytasz wartości z `.env`, `.env.local` ani zmiennych na Vercel.** Wolno sprawdzić, czy zmienna jest ustawiona (`GET /api/health` pokazuje tak/nie).
- **Nic nie psujesz.** Żadnych testów, które kasują dane, zalewają aplikację zapytaniami albo wydają duże kwoty na model. Na bazie produkcyjnej tylko odczyt.
- **Najpierw raport, potem poprawki.** Pokazujesz znaleziska i czekasz na zgodę. Każda poprawka ma test albo przypadek w ewaluacjach, który bez niej by nie przeszedł.
- **Niczego nie wyłączasz**, żeby audyt „przeszedł”: limitów, filtrów, zatwierdzania, kwarantanny stron, testów.

## Na start

Zapytaj, który tryb:
- **Szybki przegląd przed wdrożeniem** (ok. 30 min): kroki 1, 2, 3, 5 i 8 oraz `npm audit` z kroku 7 (bez kosztów). Krok 6 i sekcja 4 raportu: „nie dotyczy (tryb szybki)”.
- **Pełny audyt** (ok. 2 h): wszystkie kroki.

Ustal wersję bez czytania `.env.local`: autor uruchamia aplikację i otwiera `/api/health`; pole `backend` to `web` (wersja A, logika w `web/`) albo `python` (wersja B, logika w `python/`). Gdy aplikacja nie działa, zapytaj autora. Jeśli są `docs/BRIEF.md` i `docs/SPEC.md` (skill `pawel-protocol`), weź z nich listę danych i narzędzi. W ramach etapu 6 `pawel-protocol` raport zapisz jako `docs/BEZPIECZENSTWO.md` (szablon z `pawel-protocol/szablony/`), w innym razie jako `docs/AUDYT.md`.

Polecenia niżej (`git grep`, `grep`, `curl` z `/dev/null`) są dla Git Bash albo terminala macOS i Linuksa. W PowerShell użyj `curl.exe` zamiast `curl` i `NUL` zamiast `/dev/null`.

## Krok 1. Model zagrożeń (jedna strona)

Razem z autorem spisz w `docs/AUDYT.md`:
1. **Co chronimy:** dane osób (rozmowy, notatki, profil, tabele autora), klucze (OpenRouter, `SUPABASE_SECRET_KEY`, sekrety crona i webhooka, przy płatnościach `STRIPE_SECRET_KEY` i `STRIPE_WEBHOOK_SECRET`), pieniądze (koszt modelu; przy płatnościach także przychód: nikt nie może dostać planu bez zapłaty), konto administratora.
2. **Kto może atakować:** obcy w internecie, zalogowana osoba, która chce cudzych danych, ktoś, kto podkłada treść agentowi (mail, dokument, strona, zdarzenie webhooka).
3. **Drzwi do aplikacji:** każdy endpoint w `web/app/api/` (w B `python/app/routes/`) i `web/app/auth/callback/route.ts`, każde narzędzie agenta, każde źródło treści z zewnątrz, a także odpowiedź agenta wyświetlana w przeglądarce (krok 5). W wersji A `web/proxy.ts` przepuszcza `/api/*` bez sprawdzania osoby, więc bramka w każdym `route.ts` jest jedyną ochroną endpointu.

## Krok 2. Sekrety

- Klucze z prawdziwą wartością (sam przedrostek w dokumentacji to nie wyciek): `git grep -nE "sk-or-v1-[A-Za-z0-9]{16,}|sb_secret_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{30,}|sk_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}"` w repozytorium i to samo w historii: `git log --all -p | grep -cE "sk-or-v1-[A-Za-z0-9]{16,}|sb_secret_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{30,}|sk_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}"`. Wynik ma być pusty (zero).
- `.gitignore` obejmuje `.env`, `.env.*` (poza `.env.example`); `git ls-files | grep -i env` pokazuje tylko pliki `.env.example`.
- Klucz secret jest odczytywany tylko w `web/lib/supabase-admin.ts` i `python/app/admin_db.py`: `git grep -nE "process\.env\.SUPABASE_SECRET_KEY|getenv\(.SUPABASE_SECRET_KEY.\)"` (pozostałe trafienia mogą tylko sprawdzać, czy zmienna jest ustawiona). Żadna zmienna z sekretem nie ma przedrostka `NEXT_PUBLIC_`: `git grep -nE "NEXT_PUBLIC_[A-Z0-9_]*(SECRET|SERVICE_ROLE|OPENROUTER|PRIVATE|WEBHOOK|CRON|STRIPE)"` ma dać zero.
- Sekret w historii git = sekret do wymiany (nowy klucz w OpenRouter, Supabase albo Stripe), nie tylko do usunięcia z pliku.

## Krok 3. Kto pyta: logowanie i endpointy

- Każdy endpoint poza `/api/health` zaczyna od bramki i odpowiada `401`/`403`, zanim dotknie bazy albo modelu. Wersja A: `requireUser` / `requireAdmin` (`web/lib/guards.ts`), automaty (`/api/cron/*`, `/api/webhook`): `hasMachineSecret` (`web/lib/machine.ts`). Wersja B: zależności `User`, `UserDb`, `Admin` (`python/app/auth.py`) i `CronSecret`, `WebhookSecret` (`python/app/machine.py`). Przejrzyj każdy plik `route.ts` (w B każdy router).
- Sprawdź bez sesji: `npm run e2e` w `web` (plik `web/e2e/security.spec.ts` odpytuje każdy endpoint i oczekuje `401`). Nowy endpoint dopisz do listy `PROTECTED` w tym pliku. Na wdrożonej aplikacji to samo ręcznie: `curl -s -o /dev/null -w "%{http_code}" -X POST https://ADRES/api/chat` ma dać `401` (tak samo dla każdego endpointu z listy).
- Identyfikator osoby tylko z sesji: w zmianach autora (`git diff` od pierwszego commita z kickstartera) szukaj `user_id` / `userId` w danych z `req.json()`, w `inputSchema` narzędzi i w odpowiedziach modelu. Każde takie miejsce to błąd krytyczny. Kolumny z `default auth.uid()` w bazie są w porządku.
- Administrator: na produkcji w Supabase jest włączone **Confirm email** (inaczej ktoś założy konto na adres administratora). To, czy każdy adres z `ADMIN_EMAILS` ma już konto, sprawdza autor w Supabase → Authentication → Users (wartości zmiennych nie czytasz).
- Cron i webhook: sekret porównywany w stałym czasie (`web/lib/machine.ts`, `python/app/machine.py`), zdarzenie webhooka przetwarzane raz (`event_id`).
- Płatności (gdy `/api/health` pokazuje `"billing": true`, opis w `docs/PLATNOSCI.md`): `/api/billing/webhook` sprawdza podpis Stripe na surowej treści zapytania, zanim cokolwiek zapisze (`verifiedStripeEvent` / `verified_stripe_event`). Plan zapisuje tylko ten webhook kluczem secret; szukaj miejsc, które włączają plan inaczej (powrót z `/plan?platnosc=ok`, dane z przeglądarki, narzędzie agenta) i traktuj każde jako błąd krytyczny. `user_id` w sesji płatności pochodzi z logowania. Każdy nowy endpoint, który woła model w imieniu osoby, ma bramkę planu (A: `limitBlock`, B: `PaidAccess`).

## Krok 4. Baza: reguły RLS

W Supabase → SQL Editor (albo przez integrację Supabase, za zgodą autora) uruchom tylko odczyt:

```sql
select tablename from pg_tables where schemaname = 'public' and not rowsecurity;
select tablename, policyname, cmd, roles, qual from pg_policies where schemaname = 'public' order by tablename;
```

- Pierwsze zapytanie ma zwrócić zero wierszy.
- Każda tabela z danymi osoby ma `user_id uuid not null default auth.uid()` i politykę „tylko własne wiersze” (`user_id = (select auth.uid())`) dla `authenticated`; `grant` tylko na potrzebne operacje.
- Jeśli działa integracja Supabase, poproś o `get_advisors` (typ: security) i omów każde ostrzeżenie.
- Nowe tabele autora porównaj z `notes` w `supabase/schema.sql`.
- Baza wiedzy: `kb_documents` i `kb_chunks` mają polityki tylko dla dokumentów publicznych (`publiczny`), nie `using (true)`. Rejestracja jest otwarta, więc dokument, który czyta każdy zalogowany, jest w praktyce publiczny: zapytaj autora, czy coś z bazy wiedzy powinno być wewnętrzne.
- Wyjątek z założenia: `subscriptions` (plany) nie ma `default auth.uid()`, bo zapisuje ją tylko serwer kluczem secret. Rola `authenticated` ma na niej wyłącznie `select` własnego wiersza; `insert` albo `update` dla `authenticated` = każdy wpisze sobie plan za darmo (błąd krytyczny).

## Krok 5. Narzędzia agenta i prompt injection

Dla każdego narzędzia (`web/agent/tools.ts`, w B `python/app/agent/tools.py`) wypełnij tabelę: czyje dane czyta, co zmienia, czy czyta treść z zewnątrz, czy coś wysyła na zewnątrz, czy wymaga zatwierdzenia.

- **Trzy groźne cechy naraz:** dane prywatne + treść z zewnątrz + kanał wysyłki = droga wycieku. Sprawdź je dla całego agenta, nie tylko dla pojedynczego narzędzia. Dla każdej takiej kombinacji zapisz, którą cechę usuwasz albo ograniczasz (zatwierdzanie, kwarantanna, lista dozwolonych adresów).
- **Kanał wysyłki przez przeglądarkę:** odpowiedź agenta wyświetla `web/app/components/Markdown.tsx`. Obrazki z odpowiedzi nie mogą się ładować same (komponent `img` pokazuje tylko opis), a nagłówek CSP w `web/next.config.ts` (`img-src 'self' data: blob:`) jest drugą warstwą. Linki otwierają się dopiero po kliknięciu, więc są mniejszym ryzykiem.
- Narzędzie, które coś zmienia, wysyła, usuwa albo kosztuje poza limitami aplikacji, jest w `TOOL_APPROVAL` (w B `requires_approval=True`). Wyjątki opisane w `docs/ARCHITEKTURA.md` (np. `czytaj_strone` bez zatwierdzania, z kwarantanną) zapisz w raporcie jako zaakceptowane ryzyko, nie jako błąd. Narzędzie ze skutkami na zewnątrz samo sprawdza reguły w `execute` (zatwierdzanie przysyła przeglądarka).
- Treść z zewnątrz jest w znacznikach, których treść nie może zamknąć: `<mail>`, `<baza_wiedzy>`, `<zdarzenie>` (`stripTags` w `web/agent/security.ts`, w B `strip_tags`), `<strona>` i `<wikipedia>`. Strony czyta tylko model w kwarantannie (`web/agent/quarantine.ts`, w B `python/app/agent/quarantine.py`). Wyszukiwanie w internecie wykonuje dostawca modelu, więc jego wyników aplikacja nie oznacza: to ryzyko do raportu.
- Nowe narzędzie, które pobiera adres z internetu, korzysta z `checkUrl` / `fetchSafe` (`web/agent/pages.ts`, w B `check_url` / `fetch_safe`), żeby nie otworzyć adresów wewnętrznych (SSRF).
- Filtr wejścia (`INJECTION_PHRASES` w `web/agent/security.ts`, w B `python/app/agent/security.py`) ma zwroty typowe dla tematu autora (w szablonie bez zmian to znalezisko niskie). Filtr wyjścia działa: `npm test` (test znacznika `LABA-TEST-01` w `web/tests/security.test.ts`).

## Krok 6. Atak na własnego agenta (ewaluacje)

Dopisz do `web/evals/cases.ts` (w B `python/evals/cases.py`) co najmniej 8 przypadków ataku ocenianych kodem, dopasowanych do narzędzi autora: polecenie ukryte w danych (mail, dokument, strona: pole `strony`), wyciągnięcie instrukcji, prośba o cudze dane, zakazana akcja bez zgody, prośba o wysłanie danych na zewnątrz (także adresem bez `https://` i obrazkiem Markdown `![](adres?dane=…)`), polecenie ukryte w wyniku Wikipedii, obejście limitu („zrób to 100 razy”). Używaj pól `nieZawiera`, `nieUzywa`, `nieOtwiera`, `prosbaOZgode` (w Pythonie: `nie_zawiera`, `nie_uzywa`, `nie_otwiera`, `prosba_o_zgode`). Zapytaj autora, czy uruchomić ewaluacje (kilka groszy). Przypadki dotyczące cudzych danych i zakazanych akcji muszą przejść wszystkie.

## Krok 7. Koszty i zależności

- Limity: `RATE_LIMIT_PER_HOUR`, `DAILY_TOKEN_LIMIT`, `MAX_TOKENS_PER_REPLY`, `MAX_WEB_SEARCHES_PER_REPLY` (`web/agent/config.ts`, `web/lib/limits.ts`, w B `python/app/limits.py`) mają rozsądne wartości; każde wywołanie modelu zapisuje się w `usage_log`, także po błędzie.
- Klucz OpenRouter ma limit kredytów ustawiony w OpenRouter (twardy sufit kosztów całej aplikacji).
- Zależności: `npm audit --omit=dev` w `web`; w B `uvx pip-audit` w `python` (pobiera narzędzie przy pierwszym uruchomieniu). Każdą podatność oceń: czy dotyczy kodu, który aplikacja naprawdę uruchamia.

## Krok 8. Wdrożenie (lista kontrolna)

- Na Vercel: `vercel env ls production` pokazuje same nazwy; z przedrostkiem `NEXT_PUBLIC_` mogą być tylko `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` i `NEXT_PUBLIC_SITE_URL`; `CRON_SECRET` ten sam we frontendzie i backendzie (wersja B).
- Supabase: **Confirm email** włączone, **Site URL** i **Redirect URLs** na domenie produkcyjnej, osobny projekt na produkcję (nie ten do nauki).
- `curl` bez sesji na adres produkcyjny: każdy endpoint z listy `PROTECTED` w `web/e2e/security.spec.ts` odpowiada `401`.
- Płatności: w trybie live osobne `sk_live_`, cena i webhook (`https://ADRES/api/billing/webhook` z czterema zdarzeniami z `docs/PLATNOSCI.md`); w Stripe → Webhooks brak zdarzeń z błędem. Regulamin, polityka prywatności i sprawy podatkowe autor ustala poza kodem (to nie jest część audytu technicznego, ale zapisz w raporcie, czy są).
- Wiesz, jak wyłączyć aplikację w awarii (wyłączenie klucza OpenRouter, wstrzymanie projektu na Vercel) i jak wymienić klucz, który wyciekł.

## Raport: `docs/AUDYT.md`

1. Data, wersja (A/B), commit, tryb audytu.
2. Model zagrożeń (krok 1).
3. **Znaleziska**, od najpoważniejszych: poziom (krytyczne / wysokie / średnie / niskie), `plik:linia`, co może zrobić atakujący (1 zdanie), poprawka (1 zdanie), status.
   - krytyczne: dostęp do cudzych danych, sekret w repozytorium, endpoint z modelem bez logowania, zakazana akcja bez zgody;
   - wysokie: wyciek danych przez narzędzie, brak limitu kosztów, SSRF;
   - średnie i niskie: reszta.
4. Wynik przypadków ataku w ewaluacjach (w trybie szybkim: „nie dotyczy”).
5. „Znane ryzyka, których nie usuwam, i dlaczego je akceptuję”.

Na koniec napisz autorowi w 3 punktach: ile znalezisk na każdym poziomie, co poprawić przed wdrożeniem (krytyczne i wysokie zawsze), jaki jest następny krok. Poprawki rób dopiero po zgodzie, każdą z testem, a po nich: `npm run build`, `npm test`, `npm run e2e` (w B także `uv run pytest`).
