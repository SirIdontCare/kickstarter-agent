# Płatności: abonament za aplikację (moduł opcjonalny)

Moduł pozwala brać pieniądze za korzystanie z aplikacji: osoba wykupuje plan miesięczny (albo roczny) przez Stripe, a bez planu nie rozmawia z agentem. Działa w obu wersjach (A i B) i jest **wyłączony, dopóki nie wpiszesz trzech zmiennych `STRIPE_*`**. Bez nich aplikacja działa jak dotąd, za darmo dla każdej zalogowanej osoby.

## Co dzieje się, gdy moduł jest włączony

- W menu pojawia się zakładka **Plan** (`/plan`) z ceną pobraną ze Stripe i przyciskiem **Wykup dostęp**.
- Płatność odbywa się na stronie Stripe (Stripe Checkout). Numer karty nigdy nie trafia do Twojej aplikacji.
- Bez aktywnego planu czat, podsumowanie, misje i triage odpowiadają komunikatem „Ta funkcja wymaga aktywnego planu…” (kod `402`). Logowanie, historia rozmów, profil i strona Plan działają dalej.
- Administrator (`ADMIN_EMAILS`) ma dostęp zawsze, bez planu.
- Osoba z planem ma przycisk **Zarządzaj planem**: panel Stripe do zmiany karty, faktur i rezygnacji. Po rezygnacji plan działa do końca opłaconego okresu.
- Limity kosztów (godzinowy i dzienny) obowiązują także osoby z planem.

## Włączenie w trybie testowym (ok. 20 minut, bez prawdziwych pieniędzy)

1. **Konto Stripe.** Załóż konto na [stripe.com](https://stripe.com) i pracuj w trybie testowym (przełącznik *Test mode* albo *Sandbox* w panelu). W trybie testowym nic nie jest pobierane.
2. **Produkt i cena.** Panel Stripe → **Product catalog** → **Add product**. Nazwa, np. „Plan Pro”, cena cykliczna (*Recurring*), np. 49 PLN miesięcznie. Po zapisaniu skopiuj identyfikator ceny: zaczyna się od `price_`.
3. **Klucz.** **Developers** → **API keys** → *Secret key* (zaczyna się od `sk_test_`).
4. **Panel klienta.** **Settings** → **Billing** → **Customer portal** → zapisz ustawienia (włącz rezygnację i zmianę karty). Bez tego przycisk „Zarządzaj planem” zwróci błąd.
5. **Baza.** Uruchom jeszcze raz cały `supabase/schema.sql` w Supabase → SQL Editor. Dochodzi tabela `subscriptions`. Skrypt można uruchamiać wiele razy.
6. **Zdarzenia ze Stripe na Twój komputer.** Stripe zawiadamia aplikację o płatności (webhook), ale nie dosięgnie `localhost`. Lokalnie przekazuje je [Stripe CLI](https://docs.stripe.com/stripe-cli):
   ```
   stripe login
   stripe listen --forward-to localhost:3000/api/billing/webhook
   ```
   Program wypisze sekret zaczynający się od `whsec_`. Zostaw to okno otwarte, póki testujesz. Ten sam adres działa w wersji B: frontend przekazuje zdarzenie do Pythona.
7. **Zmienne.**
   - Wersja A: w `web/.env.local` wpisz `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`. Adres powrotu po płatności to `NEXT_PUBLIC_SITE_URL` (lokalnie `http://localhost:3000`).
   - Wersja B: te same trzy zmienne wpisz w `python/.env`, a do tego `SITE_URL=http://localhost:3000`.

   Uruchom aplikację ponownie. `http://localhost:3000/api/health` powinno pokazać `"billing": true`.
8. **Próba.** Zaloguj się kontem, którego **nie ma** w `ADMIN_EMAILS`. Napisz coś w czacie: zobaczysz prośbę o plan. Wejdź w **Plan** → **Wykup dostęp**. Karta testowa: `4242 4242 4242 4242`, dowolna przyszła data, dowolny CVC. Po powrocie strona pokaże „Plan jest aktywny”, a czat odpowiada.
9. **Rezygnacja.** **Plan** → **Zarządzaj planem** → anuluj. Plan zostaje do końca okresu. Żeby od razu sprawdzić blokadę, anuluj subskrypcję w panelu Stripe ze skutkiem natychmiastowym (*Cancel immediately*): po chwili czat znowu poprosi o plan.

## Wdrożenie na Vercel

1. Panel Stripe → **Developers** → **Webhooks** → **Add endpoint**:
   - adres: `https://ADRES-APLIKACJI/api/billing/webhook` (adres frontendu także w wersji B),
   - zdarzenia: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.

   Skopiuj *Signing secret* (`whsec_…`). Jest inny niż ten ze `stripe listen`.
2. Zmienne na Vercel: wersja A w projekcie frontendu (`STRIPE_*`; `NEXT_PUBLIC_SITE_URL` już tam jest), wersja B w projekcie backendu (`STRIPE_*` i `SITE_URL` z adresem frontendu). Zrób ponowne wdrożenie (*Redeploy*).
3. Sprawdź `https://ADRES-APLIKACJI/api/health` (`"billing": true`) i przejdź jedną płatność kartą testową.

**Prawdziwe pieniądze** to osobny tryb Stripe: aktywujesz konto (dane firmy, konto bankowe), a potem tworzysz od nowa cenę, klucz (`sk_live_`) i webhook w trybie *Live* i podmieniasz trzy zmienne. Zanim to zrobisz: regulamin i polityka prywatności na stronie, a faktury, VAT i KSeF ustal z księgową. Stripe wysyła potwierdzenia płatności, ale nie zastępuje polskiej księgowości.

## Jak to działa w kodzie

| Co | Wersja A | Wersja B |
|---|---|---|
| Logika: kto ma dostęp, zapis zdarzeń, cena | `web/lib/billing.ts` | `python/app/billing.py` |
| Bramka przed modelem | `limitBlock` w `web/lib/guards.ts` (najpierw plan, potem limity) | zależność `PaidAccess` w endpointach czatu, podsumowania, misji i triage |
| Endpointy `/api/billing/*` | `web/app/api/billing/` | `python/app/routes/billing.py` |
| Klient Stripe | `web/lib/stripe.ts` | `stripe_client()` w `python/app/billing.py` |
| Strona Plan i opis planu | `web/app/components/PlanView.tsx`, `PLAN` w `web/agent/config.ts` | ta sama strona |
| Tabela | `subscriptions` w `supabase/schema.sql` | ta sama |

Przebieg płatności:

1. **Wykup dostęp** → `POST /api/billing/checkout`. Serwer tworzy sesję Stripe Checkout z identyfikatorem osoby **z sesji logowania** w metadanych subskrypcji i odsyła adres strony płatności.
2. Osoba płaci u Stripe i wraca na `/plan?platnosc=ok`. **Ten powrót niczego nie włącza**: każdy może wpisać taki adres ręcznie.
3. Stripe wysyła zdarzenie na `POST /api/billing/webhook`. Serwer sprawdza podpis (`STRIPE_WEBHOOK_SECRET`), pobiera ze Stripe aktualny stan subskrypcji i zapisuje go w `subscriptions` kluczem secret. Strona Plan przez kilka sekund sprawdza, czy plan już się pojawił.
4. Odnowienie, nieudana płatność, rezygnacja: kolejne zdarzenia, ten sam zapis.

Dostęp dają stany subskrypcji `active`, `trialing` i `past_due` (karta nie przeszła przy odnowieniu, Stripe próbuje ponownie; gdy się nie uda, subskrypcja przechodzi w `canceled` albo `unpaid` i dostęp znika).

## Zmiany, o które możesz poprosić agenta kodującego

- **Darmowa próba:** w `checkoutParams` / `checkout_params` dopisz `subscription_data.trial_period_days` (np. 7). Stripe pobierze pieniądze po próbie.
- **Kody rabatowe:** `allow_promotion_codes: true` w tych samych parametrach, a kody utwórz w Stripe.
- **Część funkcji za darmo** (np. triage bez planu): plan sprawdza `checkAccess` w `limitBlock` (wersja A) i `PaidAccess` w endpointach (wersja B). Zmieniasz to w obu wersjach naraz.
- **Opis planu na stronie:** `PLAN` w `web/agent/config.ts`. Cenę zmieniasz w Stripe (nowa cena = nowe `STRIPE_PRICE_ID`; dotychczasowi klienci zostają przy starej cenie i nie tracą dostępu).

## Bezpieczeństwo (nie łam tych zasad)

- O tym, kto zapłacił, decyduje wyłącznie zdarzenie podpisane przez Stripe. Nie włączaj planu po powrocie przeglądarki ani na podstawie czegokolwiek, co przysyła przeglądarka.
- Identyfikator osoby do płatności bierzesz z sesji logowania (`getAuth` / `current_user`), nigdy z treści zapytania.
- Tabelę `subscriptions` zapisuje tylko serwer kluczem secret. Osoba może jedynie czytać swój wiersz: nie dawaj roli `authenticated` uprawnień `insert` ani `update`.
- `STRIPE_SECRET_KEY` i `STRIPE_WEBHOOK_SECRET` są tylko na serwerze: nigdy z przedrostkiem `NEXT_PUBLIC_`, nigdy w kodzie przeglądarki.
- Podpis zdarzenia liczy się z surowej treści zapytania. Nie parsuj JSON-a przed sprawdzeniem podpisu i nie wyłączaj tolerancji czasu (chroni przed powtórką starego zdarzenia).
- Usunięcie konta w Supabase usuwa wiersz w `subscriptions`, ale nie subskrypcję w Stripe: anuluj ją w panelu Stripe, żeby nie pobierać dalej pieniędzy.

## Gdy coś nie działa

| Objaw | Co zrobić |
|---|---|
| `/api/health` pokazuje `"billing": false` | Brakuje jednej z trzech zmiennych `STRIPE_*` (w wersji B: w `python/.env`) albo aplikacja nie została uruchomiona ponownie. |
| Po płatności „Plan włączy się, gdy dotrze potwierdzenie…” i nic się nie dzieje | Zdarzenie nie dociera. Lokalnie: czy działa `stripe listen`? Online: Stripe → **Webhooks** → zdarzenia z błędem. `401` = zły `STRIPE_WEBHOOK_SECRET` (sekret ze `stripe listen` jest inny niż z panelu). `500` = brakuje `SUPABASE_SECRET_KEY` albo tabeli `subscriptions` (uruchom `supabase/schema.sql`). |
| „Nie udało się otworzyć panelu planu…” | Zapisz ustawienia **Customer portal** w Stripe (krok 4). |
| „Brak NEXT_PUBLIC_SITE_URL…” albo „Brak SITE_URL…” | Wpisz adres aplikacji (lokalnie `http://localhost:3000`). |
| „Nie udało się otworzyć płatności” | Sprawdź `STRIPE_PRICE_ID` (identyfikator ceny `price_`, nie produktu `prod_`) i czy klucz i cena są z tego samego trybu (testowy albo live). |
| Administrator nie widzi prośby o plan | Tak ma być: administrator ma dostęp zawsze. Testuj innym kontem. |
