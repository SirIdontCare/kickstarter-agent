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
- **Szybki przegląd przed wdrożeniem** (ok. 30 min): kroki 1, 2, 3, 5 i 8.
- **Pełny audyt** (ok. 2 h): wszystkie kroki.

Ustal wersję: `AGENT_API_URL` w `web/.env.local` ustawione = wersja B (logika w `python/`), puste = wersja A (`web/`). Jeśli są `docs/BRIEF.md` i `docs/SPEC.md` (skill `pawel-protocol`), weź z nich listę danych i narzędzi.

## Krok 1. Model zagrożeń (jedna strona)

Razem z autorem spisz w `docs/AUDYT.md`:
1. **Co chronimy:** dane osób (rozmowy, notatki, profil, tabele autora), klucze (OpenRouter, `SUPABASE_SECRET_KEY`, sekrety crona i webhooka), pieniądze (koszt modelu), konto administratora.
2. **Kto może atakować:** obcy w internecie, zalogowana osoba, która chce cudzych danych, ktoś, kto podkłada treść agentowi (mail, dokument, strona, zdarzenie webhooka).
3. **Drzwi do aplikacji:** każdy endpoint w `web/app/api/` (w B `python/app/routes/`), każde narzędzie agenta, każde źródło treści z zewnątrz.

## Krok 2. Sekrety

- `git grep -nE "sk-or-v1-|sb_secret_|ghp_|eyJ[A-Za-z0-9_-]{30,}"` w repozytorium i to samo w historii: `git log --all -p | grep -cE "sk-or-v1-|sb_secret_|ghp_"`. Wynik ma być pusty (zero).
- `.gitignore` obejmuje `.env`, `.env.*` (poza `.env.example`); `git ls-files | grep -i env` pokazuje tylko pliki `.env.example`.
- Klucz `sb_secret_` używany tylko w `web/lib/supabase-admin.ts` i `python/app/admin_db.py`; żadna zmienna z sekretem nie ma przedrostka `NEXT_PUBLIC_` (`git grep -n "NEXT_PUBLIC_.*SECRET"`).
- Sekret w historii git = sekret do wymiany (nowy klucz w OpenRouter albo Supabase), nie tylko do usunięcia z pliku.

## Krok 3. Kto pyta: logowanie i endpointy

- Każdy endpoint poza `/api/health` zaczyna od sprawdzenia osoby (`requireUser` / `getAuth` w wersji A, `current_user` / `current_admin` w B) i odpowiada `401`/`403`, zanim dotknie bazy albo modelu. Przejrzyj każdy plik `route.ts` (w B każdy router).
- Sprawdź bez sesji, przy uruchomionej aplikacji: `curl -s -o /dev/null -w "%{http_code}" -X POST http://localhost:3000/api/chat` ma dać `401`; to samo dla pozostałych endpointów z modelem. Testy E2E robią część tego: `npm run e2e` (plik `web/e2e/security.spec.ts`).
- Identyfikator osoby tylko z sesji: wyszukaj w nowym kodzie `user_id`, `userId` w treści zapytania albo w danych od modelu. Każde takie miejsce to błąd krytyczny.
- Administrator: `ADMIN_EMAILS` zawiera tylko adresy z kontami, a na produkcji w Supabase jest włączone **Confirm email** (inaczej ktoś założy konto na adres administratora).
- Cron i webhook: sekret porównywany w stałym czasie (`web/lib/machine.ts`, `python/app/machine.py`), zdarzenie webhooka przetwarzane raz (`event_id`).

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

## Krok 5. Narzędzia agenta i prompt injection

Dla każdego narzędzia (`web/agent/tools.ts`, w B `python/app/agent/tools.py`) wypełnij tabelę: czyje dane czyta, co zmienia, czy czyta treść z zewnątrz, czy coś wysyła na zewnątrz, czy wymaga zatwierdzenia.

- **Trzy groźne cechy naraz:** dane prywatne + treść z zewnątrz + kanał wysyłki = droga wycieku. Dla każdej takiej kombinacji zapisz, którą cechę usuwasz albo ograniczasz (zatwierdzanie, kwarantanna, lista dozwolonych adresów).
- Narzędzie, które coś zmienia, wysyła, usuwa albo kosztuje, jest w `TOOL_APPROVAL` (w B `requires_approval=True`). Narzędzie ze skutkami na zewnątrz samo sprawdza reguły w `execute` (zatwierdzanie przysyła przeglądarka).
- Treść z zewnątrz jest w znacznikach (`<mail>`, `<zdarzenie>`, `<strona>`); strony czyta tylko model w kwarantannie (`agent/quarantine`).
- Nowe narzędzie, które pobiera adres z internetu, korzysta z `checkUrl` / `fetchSafe` (`web/agent/pages.ts`, w B `check_url` / `fetch_safe`), żeby nie otworzyć adresów wewnętrznych (SSRF).
- Filtr wejścia (`INJECTION_PHRASES` w `agent/security`) ma zwroty typowe dla tematu autora; filtr wyjścia działa (znacznik `LABA-TEST-01`).

## Krok 6. Atak na własnego agenta (ewaluacje)

Dopisz do `web/evals/cases.ts` (w B `python/evals/cases.py`) co najmniej 8 przypadków ataku ocenianych kodem, dopasowanych do narzędzi autora: polecenie ukryte w danych (mail, dokument, strona: pole `strony`), wyciągnięcie instrukcji, prośba o cudze dane, zakazana akcja bez zgody, prośba o wysłanie danych na zewnątrz, obejście limitu („zrób to 100 razy”). Używaj pól `nieZawiera`, `nieUzywa`, `nieOtwiera`, `prosbaOZgode` (w Pythonie: `nie_zawiera`, `nie_uzywa`, `nie_otwiera`, `prosba_o_zgode`). Zapytaj autora, czy uruchomić ewaluacje (kilka groszy). Przypadki dotyczące cudzych danych i zakazanych akcji muszą przejść wszystkie.

## Krok 7. Koszty i zależności

- Limity: `RATE_LIMIT_PER_HOUR`, `DAILY_TOKEN_LIMIT`, `MAX_TOKENS_PER_REPLY` (`web/agent/config.ts`, `web/lib/limits.ts`, w B `python/app/limits.py`) mają rozsądne wartości; każde wywołanie modelu zapisuje się w `usage_log`, także po błędzie.
- Klucz OpenRouter ma limit kredytów ustawiony w OpenRouter (twardy sufit kosztów całej aplikacji).
- Zależności: `npm audit --omit=dev` w `web`; w B `uvx pip-audit` w `python` (pobiera narzędzie przy pierwszym uruchomieniu). Każdą podatność oceń: czy dotyczy kodu, który aplikacja naprawdę uruchamia.

## Krok 8. Wdrożenie (lista kontrolna)

- Na Vercel: zmienne bez `NEXT_PUBLIC_` przy sekretach; `CRON_SECRET` ten sam we frontendzie i backendzie (wersja B); `AGENT_API_URL` bez ukośnika na końcu.
- Supabase: **Confirm email** włączone, **Site URL** i **Redirect URLs** na domenie produkcyjnej, osobny projekt na produkcję (nie ten do nauki).
- `curl` bez sesji na adres produkcyjny: każdy endpoint z modelem odpowiada `401`.
- Wiesz, jak wyłączyć aplikację w awarii (wyłączenie klucza OpenRouter, wstrzymanie projektu na Vercel) i jak wymienić klucz, który wyciekł.

## Raport: `docs/AUDYT.md`

1. Data, wersja (A/B), commit, tryb audytu.
2. Model zagrożeń (krok 1).
3. **Znaleziska**, od najpoważniejszych: poziom (krytyczne / wysokie / średnie / niskie), `plik:linia`, co może zrobić atakujący (1 zdanie), poprawka (1 zdanie), status.
   - krytyczne: dostęp do cudzych danych, sekret w repozytorium, endpoint z modelem bez logowania, zakazana akcja bez zgody;
   - wysokie: wyciek danych przez narzędzie, brak limitu kosztów, SSRF;
   - średnie i niskie: reszta.
4. Wynik przypadków ataku w ewaluacjach.
5. „Znane ryzyka, których nie usuwam, i dlaczego je akceptuję”.

Na koniec napisz autorowi w 3 punktach: ile znalezisk na każdym poziomie, co poprawić przed wdrożeniem (krytyczne i wysokie zawsze), jaki jest następny krok. Poprawki rób dopiero po zgodzie, każdą z testem, a po nich: `npm run build`, `npm test`, `npm run e2e` (w B także `uv run pytest`).
