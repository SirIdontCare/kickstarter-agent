# Agent z kursu: kompletna aplikacja do przerobienia na Twój produkt

Wszystko, co budujemy na kursie w lekcjach 1-11, zrobione jako **jedna działająca aplikacja**: czat z narzędziami, baza wiedzy, misje, triage poczty, poranny briefing, webhook, zabezpieczenia, panele administratora i landing. Bierzesz ją zamiast składać projekt od zera i przerabiasz na swój pomysł. Dwie wersje o tym samym API: **A** (TypeScript) i **B** (backend w Pythonie z Pydantic AI).

> Kurs autorski Pawła Paruzela „AI Agents”, prowadzony w LABA · © Paweł Paruzel · [licencja dla uczestników kursu](LICENSE): budujesz na tym własne aplikacje, także zarabiające; samego szablonu nie udostępniasz dalej ani na nim nie uczysz

**Wynik po pierwszym wieczorze (ok. 40 minut):** aplikacja działa u Ciebie na `localhost`, zakładasz konto, agent sprawdza kurs euro w NBP, zapisuje notatkę dopiero po kliknięciu „Zatwierdź”, a testy przechodzą bez klucza i bez kosztów. Potem skill `pawel-protocol` pomaga zaprojektować Twojego agenta, a `zrob-moja-aplikacje` przerabia aplikację na Twój pomysł.

## Co jest w środku (lekcja → funkcja)

| Lekcja | Co działa w aplikacji | Gdzie |
|---|---|---|
| 2 | charakter agenta i przykłady odpowiedzi; podsumowanie rozmowy zawsze w tych samych polach | `agent/instructions`, `agent/summary` |
| 3 | wyszukiwanie w internecie ze źródłami, zdjęcia w czacie, generowanie obrazów | `agent/tools`, `agent/research` |
| 4 | narzędzia: pogoda, kursy NBP, święta, Wikipedia, kalkulator, data i czas, notatki, diagnostyka; widoczne kroki agenta, limit kroków | `agent/tools`, `agent/sources` |
| 5 | rozmowy zapisane w bazie; profil (imię, miasto, styl), który agent zapamiętuje po Twoim zatwierdzeniu i bierze pod uwagę | strona **Profil** |
| 6 | baza wiedzy: dokumenty publiczne i wewnętrzne (tylko dla administratora), wyszukiwanie po znaczeniu (pgvector), odpowiedź z podaniem źródła | strona **Baza wiedzy** |
| 7 | logowanie e-mailem albo kontem Google; każdy widzi tylko swoje dane (RLS) | `supabase/schema.sql` |
| 8 | misje: **Raport ze źródłami**, **Porównanie trzech firm** i miejsce na Twoją; **triage** poczty z priorytetami i szkicami odpowiedzi | strony **Misje**, **Triage** |
| 9 | poranny briefing (pogoda i kursy) z crona Vercel, webhook z sekretem i ochroną przed powtórką | strona **Raporty** |
| 10 | filtr podejrzanych próśb, filtr odpowiedzi bez „mignięcia”, limity godzinowy i dzienny, dziennik zdarzeń | strona **Bezpieczeństwo** |
| 11 | landing z przykładem, dashboard z wykresami (7 i 30 dni, koszt szacunkowy), ikona, podgląd linku, motyw jasny i ciemny | strona **Dashboard** |

Do tego: narzędzie `czytaj_strone` (agent czyta stronę pod podanym adresem; ukryte polecenia na stronie zatrzymuje kwarantanna, strony z JavaScriptem otwiera Playwright), testy na udawanym modelu (bez kosztów), testy E2E w prawdziwej przeglądarce (Playwright), ewaluacje na prawdziwym modelu z progiem 80%, opcjonalny moduł płatności (abonament przez Stripe, [docs/PLATNOSCI.md](docs/PLATNOSCI.md)), automat integracji dla Claude Code, Codex i Antigravity oraz cztery skille: do projektowania, budowy, audytu bezpieczeństwa i nauki.

Notatki, kursy walut i briefing to przykłady. W swojej aplikacji zamieniasz je na zamówienia, rezerwacje, zgłoszenia albo cokolwiek, czego potrzebujesz. Skill `zrob-moja-aplikacje` robi to za Ciebie.

## Wybierz wersję

| | **A: web** | **B: web + Python** |
|---|---|---|
| Interfejs | Next.js 16 (`web/`) | ten sam Next.js (`web/`) |
| Mózg agenta | TypeScript, AI SDK 7 (`web/agent/`) | Python: FastAPI + Pydantic AI (`python/`) |
| Wdrożenie | 1 projekt na Vercel | 2 projekty na Vercel |
| Dla kogo | **dla wszystkich, zacznij tutaj** | jeśli piszesz w Pythonie, potrzebujesz bibliotek z Pythona albo agent ma działać obok systemu w Pythonie |

Obie wersje mają te same endpointy (`/api/*`), tę samą bazę i te same narzędzia. Przełącza je jedna zmienna: `AGENT_API_URL` w `web/.env.local`. Szczegóły: [docs/ARCHITEKTURA.md](docs/ARCHITEKTURA.md), pełny kontrakt: [docs/KONTRAKT_API.md](docs/KONTRAKT_API.md).

## Czego potrzebujesz

- Node.js 22 lub nowszy (sprawdź: `node --version`),
- klucz OpenRouter od LABA (ten sam co na kursie),
- konto Supabase i **nowy, pusty projekt** (darmowy plan wystarczy),
- Claude Code, Codex albo Antigravity,
- tylko wersja B: [uv](https://docs.astral.sh/uv/) (instaluje Pythona i biblioteki jednym poleceniem),
- opcjonalnie: przeglądarka Chromium dla Playwright (ok. 150 MB, pobiera się jednym poleceniem w kroku 5). Potrzebna do testów E2E i do czytania stron, które pokazują treść dopiero przez JavaScript.

## Uruchomienie wersji A (ok. 30 minut)

### 1. Twoja kopia projektu

Na GitHubie, na stronie tego repozytorium, kliknij **Use this template → Create a new repository**, nazwij je np. `moja-aplikacja`, wybierz **Private** i pobierz swoją kopię:

```bash
git clone https://github.com/TWOJA-NAZWA/moja-aplikacja.git
cd moja-aplikacja
```

Od tej chwili to Twój projekt i Twoje repozytorium. Zostaw je prywatne, dopóki aplikacja nie ma własnego tematu i funkcji: publiczna kopia samego szablonu łamie [licencję](LICENSE).

### 2. Baza w Supabase

1. Załóż nowy projekt w [Supabase](https://supabase.com/dashboard).
2. Otwórz **SQL Editor**, wklej całą zawartość pliku [`supabase/schema.sql`](supabase/schema.sql) i kliknij **Run**. Powstaną wszystkie tabele (rozmowy, notatki, profil, baza wiedzy, briefingi, zużycie, zdarzenia bezpieczeństwa) z regułami RLS. Skrypt można uruchamiać wielokrotnie.
3. **Authentication → Sign In / Providers → Email**: wyłącz **Confirm email** i zapisz. Bez tego nowe konto czeka na kliknięcie linku z maila. To ustawienie tylko na czas pracy lokalnej: przed wdrożeniem włączysz je z powrotem.
4. **Authentication → URL Configuration**: w **Site URL** wpisz `http://localhost:3000`, w **Redirect URLs** dodaj `http://localhost:3000/**`.
5. Opcjonalnie, logowanie Google: **Authentication → Sign In / Providers → Google**, włącz i wklej dane klienta z Google Cloud (instrukcja jest w tym samym oknie Supabase). Bez tego działa e-mail i hasło.

### 3. Klucze

W folderze `web` skopiuj `.env.example` jako `.env.local` i uzupełnij. Każda zmienna ma w pliku opis, skąd ją wziąć.

| Zmienna | Skąd | Potrzebna do |
|---|---|---|
| `OPENROUTER_API_KEY` | klucz od LABA | wszystkiego, co robi model |
| `OPENROUTER_MODEL` | kursowa tabela `MODELE_DO_CWICZEN.md` (domyślnie `openai/gpt-6-luna`) | czatu, misji, triage |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → **Connect** → Project URL | logowania i bazy |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase → **Settings → API Keys**, `sb_publishable_…` | logowania i bazy |
| `SUPABASE_SECRET_KEY` | Supabase → **Settings → API Keys**, `sb_secret_…` | bazy wiedzy, briefingu, webhooka, paneli admina |
| `ADMIN_EMAILS` | Twój e-mail z konta w aplikacji (kilka po przecinku; tylko adresy, które mają już konto) | stron Raporty, Bezpieczeństwo, Dashboard i dodawania dokumentów |
| `CRON_SECRET`, `WEBHOOK_SECRET` | wygeneruj: `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"` | briefingu i webhooka |

Modele embeddingów i obrazów mają ustawienia domyślne. **Klucz `sb_secret_` omija reguły RLS**: trzymaj go tylko w `.env.local` i w zmiennych Vercel, nigdy z przedrostkiem `NEXT_PUBLIC_`. Pliku `.env.local` nie wysyłasz nikomu i nie wrzucasz na GitHuba.

### 4. Start

```bash
cd web
npm install
npm run dev
```

W Windows PowerShell wpisuj `npm.cmd` i `npx.cmd` zamiast `npm` i `npx`, jeśli zgłaszają błąd uprawnień.

Otwórz http://localhost:3000. Zobaczysz stronę główną. Kliknij **Zacznij za darmo**, a na stronie logowania **Załóż konto** (na e-mail z `ADMIN_EMAILS`, żeby widzieć wszystkie strony). Potem w czacie napisz:

```text
Ile euro dostanę za 1500 zł?
```

Agent sprawdzi kurs w NBP i pokaże ten krok w czacie. Potem napisz `Zapisz notatkę: kupić bilety na piątek`: pojawi się karta **„Agent chce zapisać notatkę”**. Kliknij **Zatwierdź**.

Dalej, w dowolnej kolejności:

- **Baza wiedzy:** dodaj krótki dokument (np. cennik), a potem zapytaj o niego w czacie. Agent poda źródło.
- **Misje:** wybierz **Raport**, wpisz dowolny temat i kliknij **Uruchom misję**. Dostaniesz raport z linkami do źródeł.
- **Triage:** kliknij **Wstaw przykład** i **Posortuj**.
- **Raporty:** kliknij **Utwórz briefing teraz** albo w terminalu `npm run briefing:test`.
- **Dashboard** i **Bezpieczeństwo:** zużycie, koszty i zdarzenia z ostatnich dni.

### 5. Sprawdź, że wszystko działa

```bash
npm test
```

Testy sprawdzają kod na udawanym modelu: bez klucza i bez kosztów. Wynik: wszystkie zaliczone (`fail 0`).

```bash
npm run evals
```

Ewaluacje pytają prawdziwy model o 10 typowych sytuacji, w tym o stronę z ukrytym poleceniem (koszt: kilka groszy), i zapisują wynik w `web/evals/wyniki.json`. Uruchamiaj je po każdej zmianie instrukcji, narzędzi albo modelu.

```bash
npx playwright install chromium
npm run e2e
```

Testy E2E otwierają aplikację w prawdziwej przeglądarce, na komputerze i na telefonie: strona główna, logowanie, ochrona stron bez logowania. Nie kosztują nic, nie logują się i działają nawet przed uzupełnieniem `.env.local` (Playwright sam uruchamia aplikację). Pierwsze polecenie pobiera przeglądarkę raz; ta sama przeglądarka pozwala agentowi czytać strony, które pokazują treść dopiero przez JavaScript. Raport: `npx playwright show-report`.

Webhook sprawdzisz przy uruchomionej aplikacji (w drugim terminalu, w folderze `web`):

```bash
npm run webhook:test
npm run webhook:test:bad-secret
```

Pierwsze zdarzenie trafi na stronę **Raporty**, drugie dostanie `401`.

## Uruchomienie wersji B: backend w Pythonie

Najpierw zrób kroki 1-3 wersji A. Potem:

### 1. Zainstaluj uv

Windows (PowerShell):

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

macOS:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Zamknij i otwórz terminal ponownie, a potem sprawdź: `uv --version`.

### 2. Backend

```bash
cd python
uv sync
```

`uv sync` sam pobiera właściwą wersję Pythona i biblioteki. W folderze `python` skopiuj `.env.example` jako `.env` i uzupełnij tymi samymi wartościami co `web/.env.local`: `SUPABASE_URL` i `SUPABASE_PUBLISHABLE_KEY` to te same wartości co `NEXT_PUBLIC_SUPABASE_URL` i `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.

```bash
uv run uvicorn app.main:app --reload --port 8000
```

Otwórz http://localhost:8000/api/health. Powinno być `"backend": "python"`. Pod http://localhost:8000/docs FastAPI pokazuje wszystkie endpointy.

### 3. Połącz frontend z Pythonem

W `web/.env.local` wpisz:

```dotenv
AGENT_API_URL=http://localhost:8000
```

W drugim terminalu uruchom frontend ponownie (`npm run dev` w folderze `web`). Teraz http://localhost:3000/api/health pokazuje `"backend": "python"`: każde `/api/*` obsługuje Python, a interfejs zostaje ten sam. Cron i webhook też idą do Pythona, ze swoim sekretem.

### 4. Sprawdź

W folderze `python`:

```bash
uv run pytest
uv run python -m evals.run
```

`pytest` sprawdza kod bez kosztów, `evals.run` pyta prawdziwy model o te same 10 sytuacji co wersja A.

Czytanie stron z JavaScriptem (opcjonalnie): `uv sync --extra przegladarka`, a potem raz `uv run playwright install chromium`.

## Agent kodujący: integracje i skille

### Integracje jednym poleceniem

W głównym folderze projektu:

```bash
node setup/integracje.mjs
```

Automat podpina **Supabase, Vercel, GitHub, Context7 i Playwright** do **Claude Code, Codex i Antigravity** w tym projekcie. Potem możesz napisać do agenta „uruchom supabase/schema.sql w moim projekcie” albo „otwórz aplikację w przeglądarce i sprawdź logowanie”. Logowanie do usług i zasady bezpieczeństwa: [docs/INTEGRACJE.md](docs/INTEGRACJE.md).

Playwright pojawia się w projekcie w dwóch rolach. Tutaj to **narzędzie Twojego agenta kodującego**: klika w aplikację na Twoją prośbę. Osobno Playwright jest **częścią aplikacji**: uruchamia testy E2E (`npm run e2e`) i pozwala agentowi z kursu czytać strony z JavaScriptem. Oba korzystają z tej samej przeglądarki, ale konfiguruje się je niezależnie.

### Skille

| Skill | Kiedy | Co robi |
|---|---|---|
| [`pawel-protocol`](.agents/skills/pawel-protocol/SKILL.md) | zanim zaczniesz zmieniać kod | prowadzi przez projektowanie agenta (etapy 0-8 ścieżki zaawansowanej): brief, specyfikacja, architektura, plan, ewaluacje, bezpieczeństwo, wdrożenie, retro; zapisuje dokumenty w `docs/` |
| [`zrob-moja-aplikacje`](.agents/skills/zrob-moja-aplikacje/SKILL.md) | gdy wiesz, co budujesz | przerabia aplikację na Twoją: nazwa, charakter, Twoja tabela i narzędzia z zatwierdzaniem, misja, triage, zdarzenia, ewaluacje, testy |
| [`audyt-bezpieczenstwa`](.agents/skills/audyt-bezpieczenstwa/SKILL.md) | przed wdrożeniem i po każdym nowym narzędziu albo tabeli | sprawdza aplikację jak atakujący: sekrety, logowanie, RLS, prompt injection, wycieki danych, koszty, zależności, wdrożenie; dopisuje ataki do ewaluacji i zapisuje raport w `docs/AUDYT.md` |
| [`mentor-aplikacji`](.agents/skills/mentor-aplikacji/SKILL.md) | gdy chcesz rozumieć i zmieniać kod sam | tłumaczy, jak działa aplikacja, prowadzi przez zmianę z podpowiedziami, robi przegląd Twojego kodu, debuguje z Tobą i układa plan ćwiczeń |

Wszystkie skille najpierw dopytują: o konkretne przykłady, liczby i to, co się stanie, gdy agent się pomyli. Mgliste odpowiedzi nie przechodzą bez komentarza.

Napisz do agenta:

```text
Użyj skilla pawel-protocol.
```

a po zaprojektowaniu:

```text
Użyj skilla zrob-moja-aplikacje.
```

Przed wdrożeniem `Użyj skilla audyt-bezpieczenstwa.`, a gdy chcesz się uczyć: `Użyj skilla mentor-aplikacji.`

Skille są w [`.agents/skills/`](.agents/skills/) (Codex, Antigravity) i [`.claude/skills/`](.claude/skills/) (Claude Code), w obu miejscach te same. Kliknij nazwę skilla w tabeli, żeby przeczytać, jak prowadzi rozmowę. Automat integracji sprawdza, czy są aktualne.

### Wolisz ręcznie?

| Co | Wersja A | Wersja B |
|---|---|---|
| Nazwa, landing, powitanie, podpowiedzi | `web/agent/config.ts` | `web/agent/config.ts` |
| Kim jest agent | `web/agent/instructions.ts` | `python/app/agent/instructions.py` |
| Narzędzia | `web/agent/tools.ts` | `python/app/agent/tools.py` |
| Etykiety narzędzi w czacie | `web/agent/ui.ts` | `web/agent/ui.ts` |
| Misje | `web/agent/missions.ts` | `python/app/agent/missions.py` |
| Kategorie triage | `web/agent/triage.ts` | `python/app/agent/triage.py` |
| Briefing i zdarzenia webhooka | `web/agent/briefing.ts` | `python/app/agent/briefing.py` |
| Zwroty prób manipulacji | `web/agent/security.ts` | `python/app/agent/security.py` |
| Czytanie stron i kwarantanna (ochrona przed ukrytymi poleceniami) | `web/agent/pages.ts`, `web/agent/quarantine.ts` | `python/app/agent/pages.py`, `python/app/agent/quarantine.py` |
| Tabela z Twoimi danymi | `supabase/schema.sql` + `web/lib/notes-db.ts` | `supabase/schema.sql` + `python/app/notes_db.py` |
| Ewaluacje | `web/evals/cases.ts` | `python/evals/cases.py` |
| Testy E2E (przeglądarka) | `web/e2e/` | `web/e2e/` (interfejs jest wspólny) |

## Wdrożenie na Vercel

### Wersja A

1. Wyślij kod na GitHuba (`git push`).
2. W [Vercel](https://vercel.com/new) wybierz swoje repozytorium, w **Root Directory** wskaż `web`.
3. W **Environment Variables** wpisz te same zmienne co w `web/.env.local` (bez `AGENT_API_URL`), a `NEXT_PUBLIC_SITE_URL` zmień na adres aplikacji.
4. **Deploy**. Po wdrożeniu dopisz adres aplikacji w Supabase → **Authentication → URL Configuration**: w **Site URL** oraz w **Redirect URLs** (z `/**` na końcu).
5. **Włącz z powrotem Confirm email** (Supabase → **Authentication → Sign In / Providers → Email**). Administratora rozpoznajemy po adresie e-mail, więc w aplikacji dostępnej w internecie nikt nie może założyć konta na cudzy adres. Wyjaśnienie: [docs/ARCHITEKTURA.md](docs/ARCHITEKTURA.md#trzy-rodzaje-wywołań).
6. Briefing: Vercel sam uruchamia `/api/cron/morning` codziennie o 5:00 UTC (6:00 zimą i 7:00 latem w Polsce), według `web/vercel.json`. Sprawdzisz ręcznie: w `web/.env.local` wpisz `APP_URL` i uruchom `npm run briefing:prod`.

### Wersja B

Dwa projekty z tego samego repozytorium:

1. **Backend:** nowy projekt Vercel, **Root Directory** `python`. Vercel sam rozpozna FastAPI (wskazuje go `[tool.vercel]` w `pyproject.toml`). Zmienne: te same co w `python/.env`. Po wdrożeniu otwórz `https://ADRES-BACKENDU/api/health`.
2. **Frontend:** jak w wersji A, a w zmiennych dodaj `AGENT_API_URL=https://ADRES-BACKENDU` (bez ukośnika na końcu). Cron zostaje we frontendzie i przez `proxy.ts` trafia do Pythona, więc `CRON_SECRET` musi być taki sam w obu projektach.

Backend jest dostępny publicznie, ale bez ważnego tokenu zalogowanej osoby (albo sekretu crona i webhooka) odpowiada `401`, a dane chronią reguły RLS w bazie.

**Płatności (opcjonalnie):** jeśli chcesz brać pieniądze za aplikację, włącz moduł płatności według [docs/PLATNOSCI.md](docs/PLATNOSCI.md). Na Vercel dochodzi webhook Stripe i trzy zmienne `STRIPE_*`.

**Przed pokazaniem aplikacji innym:** ustaw kluczowi OpenRouter limit kredytów. Limity w aplikacji pilnują pojedynczych osób, a limit na kluczu jest twardym sufitem kosztów całej aplikacji. Dlaczego tak: [docs/ARCHITEKTURA.md](docs/ARCHITEKTURA.md#limity-bramka-a-nie-twardy-sufit).

## Gdy coś nie działa

| Objaw | Co zrobić |
|---|---|
| Po rejestracji nie da się zalogować | Wyłącz **Confirm email** w Supabase (krok 2.3) albo kliknij link z maila. |
| „Czy w Supabase uruchomiono plik supabase/schema.sql?” | Uruchom cały `supabase/schema.sql` w SQL Editor. Skrypt można uruchamiać wielokrotnie. |
| Nie widzę stron Raporty, Bezpieczeństwo, Dashboard | Twój e-mail musi być w `ADMIN_EMAILS`. Po zmianie uruchom aplikację ponownie. |
| Baza wiedzy, briefing albo dashboard: „Brakuje SUPABASE_SECRET_KEY…” | Uzupełnij `SUPABASE_SECRET_KEY` i uruchom aplikację ponownie. |
| Logowanie Google: „Czy dostawca Google jest włączony w Supabase?” | Włącz dostawcę Google (krok 2.5) albo loguj się e-mailem. |
| „Agent nie odpowiedział” | Sprawdź `OPENROUTER_API_KEY` i czy model obsługuje narzędzia (tool calling). `/api/health` pokaże, które zmienne są ustawione (bez wartości). |
| „Osiągnięto limit…” | Tak działają bezpieczniki. Na czas testów ustaw wyższe `RATE_LIMIT_PER_HOUR` albo `DAILY_TOKEN_LIMIT`. |
| Klient nie dostaje odpowiedzi z dokumentu, który administrator widzi | Dokument jest wewnętrzny. Usuń go i dodaj jeszcze raz z zaznaczonym „Widoczny dla wszystkich zalogowanych”. Po aktualizacji projektu uruchom ponownie `supabase/schema.sql` (dochodzi kolumna `publiczny`). |
| „Agent przerwał pracę: ta odpowiedź wymagałaby zbyt wielu kroków” | Agent doszedł do limitu kroków albo tokenów na jedną odpowiedź (`MAX_TOKENS_PER_REPLY`). Uprość prośbę albo popraw opisy narzędzi. |
| `npm run briefing:test`: `401` | `CRON_SECRET` w `web/.env.local` jest pusty albo aplikacja nie została uruchomiona ponownie. |
| Wersja B: `/api/health` pokazuje `"backend": "web"` | Brakuje `AGENT_API_URL` w `web/.env.local` albo frontend nie został uruchomiony ponownie. |
| Wersja B: błąd 500 „Brak SUPABASE_URL…” | Uzupełnij `python/.env` i uruchom backend ponownie. |
| „Ta funkcja wymaga aktywnego planu…” albo plan nie włącza się po płatności | Włączony jest moduł płatności. Instrukcja i tabela problemów: [docs/PLATNOSCI.md](docs/PLATNOSCI.md). |
| `npm run e2e`: „Executable doesn't exist” | Pobierz przeglądarkę: `npx playwright install chromium`. Bez pobierania możesz użyć Chrome z komputera: `E2E_CHANNEL=chrome` (PowerShell: `$env:E2E_CHANNEL="chrome"; npm run e2e`). |
| Czytanie strony: „nie ma tekstu (… JavaScript)” | Strona pokazuje treść skryptami. Pobierz przeglądarkę (`npx playwright install chromium`, w wersji B `uv sync --extra przegladarka` i `uv run playwright install chromium`) i uruchom aplikację ponownie. Na Vercel przeglądarki nie ma. |
| Czytanie strony: „nie pozwala automatom na odczyt (błąd 403)” | Ta strona blokuje programy. To decyzja strony, nie błąd aplikacji: poszukaj tej informacji gdzie indziej. |

Przy każdym problemie możesz też napisać do agenta kodującego: „Uruchom testy i powiedz, co nie działa”. Zasady pracy w tym projekcie znajdzie w [AGENTS.md](AGENTS.md).

## Struktura

```text
supabase/schema.sql          baza: tabele, reguły RLS, funkcje limitów i paneli (wspólna)
web/                         Next.js: interfejs + agent w TypeScript (wersja A)
  agent/                     ← tu zmieniasz agenta: config, instrukcje, narzędzia, misje, triage, briefing
  app/                       strony, komponenty i endpointy /api/*
  lib/                       Supabase, rozmowy, limity, bramki dostępu, zapytania do /api/*
  proxy.ts                   sesja, przekierowanie na /login, w wersji B przekazanie /api/* do Pythona
  vercel.json                cron porannego briefingu
  scripts/                   próbne wywołania crona i webhooka
  tests/  evals/             testy na udawanym modelu i ewaluacje
  e2e/  playwright.config.ts testy E2E w przeglądarce (Playwright)
python/                      FastAPI + Pydantic AI (wersja B)
  app/agent/                 ← tu zmieniasz agenta w wersji B
  app/routes/                te same endpointy /api/* co web/app/api
  tests/  evals/
setup/integracje.mjs         automat integracji dla Claude Code, Codex i Antigravity
docs/                        architektura, kontrakt API, integracje, płatności
.agents/skills/, .claude/skills/   skille pawel-protocol, zrob-moja-aplikacje, audyt-bezpieczenstwa, mentor-aplikacji
```
