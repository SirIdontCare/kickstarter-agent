# Integracje agentów kodujących: Supabase, Vercel, GitHub, Context7, Playwright

Jedno polecenie podpina pięć usług do **Claude Code**, **Codex** i **Google Antigravity** w tym projekcie. Potem możesz pisać do agenta „utwórz tabelę w Supabase”, „sprawdź logi ostatniego wdrożenia na Vercel” albo „otwórz aplikację w przeglądarce i kliknij Zaloguj”. Agent zrobi to sam, a Ty zatwierdzasz każdy krok.

## Co daje każda integracja

| Usługa | Co agent może zrobić | Jak się loguje |
|---|---|---|
| **Supabase** | czytać tabele, uruchamiać SQL (np. `supabase/schema.sql`), sprawdzać logi i dokumentację | logowanie w przeglądarce; dostęp tylko do **jednego** projektu (Twojego) |
| **Vercel** | sprawdzać wdrożenia, logi błędów, zmienne środowiskowe | logowanie w przeglądarce |
| **GitHub** | repozytoria, issues, pull requesty | token w zmiennej `GITHUB_PERSONAL_ACCESS_TOKEN` (Claude Code, Codex) albo `gh` w terminalu (wszyscy) |
| **Context7** | aktualna dokumentacja bibliotek (Next.js 16, AI SDK 7, Pydantic AI) zamiast zgadywania z pamięci | bez logowania |
| **Playwright** | otworzyć Twoją aplikację w przeglądarce, kliknąć, wypełnić formularz, zrobić zrzut ekranu | bez logowania |

Ten Playwright to narzędzie agenta kodującego. Testy E2E aplikacji (`npm run e2e`) i czytanie stron z JavaScriptem używają Playwrighta jako biblioteki w projekcie: działają bez tej integracji (README, „Sprawdź, że wszystko działa”).

## Uruchomienie (5 minut)

W głównym folderze projektu (tam, gdzie jest ten plik `docs/`):

```bash
node setup/integracje.mjs
```

Automat:

1. sprawdza, co masz zainstalowane: Node, git, GitHub CLI, Claude Code, Codex, Antigravity;
2. bierze adres projektu Supabase z `web/.env.local` (kluczy nie wypisuje) albo pyta o niego;
3. zapisuje konfigurację dla każdego agenta:

   | Agent | Plik |
   |---|---|
   | Claude Code | `.mcp.json` |
   | Codex | `.codex/config.toml` |
   | Antigravity | `.agents/mcp_config.json` |

   Gdy plik już jest, automat zmienia w nim tylko swoje serwery (supabase, vercel, github, context7, playwright). Serwery i ustawienia dopisane przez Ciebie zostają, a poprzednia wersja pliku czeka obok jako `.bak`;
4. sprawdza, czy skille są tam, gdzie szuka ich każdy agent: `.agents/skills` (Codex, Antigravity) i `.claude/skills` (Claude Code). Wzorem jest `.agents/skills`: nieaktualną kopię w `.claude/skills` automat przenosi do `.claude/skills.bak` i kopiuje wzór na nowo;
5. pokazuje, gdzie się zalogować.

Te pliki (i kopie `.bak`) nie trafiają na GitHuba (są w `.gitignore`), bo zależą od komputera. Na nowym komputerze po prostu uruchom automat ponownie. Sprawdzenie w każdej chwili, bez zmian w plikach:

```bash
node setup/integracje.mjs --sprawdz
```

## Logowanie (raz na komputer)

- **Claude Code:** uruchom `claude` w folderze projektu i zatwierdź serwery z pliku projektu. Wpisz `/mcp`, a przy `supabase` i `vercel` wybierz **Authenticate**. Otworzy się przeglądarka.
- **Codex:** przy pierwszym uruchomieniu w projekcie zaufaj mu (trusted), potem w terminalu:

  ```bash
  codex mcp login supabase
  codex mcp login vercel
  ```

- **Antigravity:** otwórz folder projektu, wejdź w **Customizations → MCP Servers** i przy `supabase` oraz `vercel` kliknij **Authenticate**.
- **GitHub (wszyscy):** `gh auth login --web`. Dla serwera MCP GitHuba w Claude Code i Codex utwórz token: GitHub → Settings → Developer settings → **Fine-grained tokens**, dostęp tylko do repozytorium projektu. Zapisz go w zmiennej środowiskowej (Windows: `setx GITHUB_PERSONAL_ACCESS_TOKEN "token"` i nowy terminal; macOS: linia `export ...` w `~/.zshrc`).

## Zasady bezpieczeństwa

- **Osobny projekt Supabase do nauki.** Automat ogranicza agenta do jednego projektu (`project_ref`), ale ten projekt agent może zmieniać. Nie podłączaj bazy z prawdziwymi danymi klientów.
- **Czytaj, zanim zatwierdzisz.** Każde narzędzie MCP agent pokazuje do zatwierdzenia. Przy SQL, który coś usuwa (`drop`, `delete`), zatrzymaj się i zapytaj agenta, co dokładnie zrobi.
- **Tokeny i klucze tylko w zmiennych środowiskowych.** Nigdy w czacie z agentem i nigdy w plikach projektu.
- **Jedna droga na usługę.** Jeśli instalujesz oficjalne wtyczki (np. Supabase z marketplace), usuń odpowiedni wpis z konfiguracji MCP. Inaczej agent ma te same narzędzia podwójnie.

## Gdy coś nie działa

| Objaw | Co zrobić |
|---|---|
| Agent nie widzi serwerów | W Claude Code: `/mcp`. W Codex: czy projekt jest zaufany. W Antigravity: Customizations → MCP Servers → odśwież. Uruchom automat ponownie. |
| GitHub: 401 | Brak albo wygasły token w `GITHUB_PERSONAL_ACCESS_TOKEN`. Otwórz nowy terminal po `setx`. |
| Supabase: brak dostępu do projektu | Zaloguj się na konto, które ma ten projekt; sprawdź adres w `web/.env.local`. |
| Playwright nie startuje | Potrzebny Node 20+. Pierwsze uruchomienie pobiera przeglądarkę. Na Windows automat używa `cmd /c npx`. |
| Context7 wolno startuje (Codex) | W `.codex/config.toml` jest `startup_timeout_sec = 30`; zwiększ do 60. |

Stan dokumentacji narzędzi: listopad 2026. Formaty konfiguracji (`.mcp.json`, `.codex/config.toml`, `.agents/mcp_config.json`) pochodzą z oficjalnych dokumentacji Claude Code, Codex i Antigravity.
