import Link from "next/link";
import { redirect } from "next/navigation";
import { APP_FEATURES, APP_NAME, APP_TAGLINE, DAILY_TOKEN_LIMIT, LANDING, LANDING_EXAMPLE, RATE_LIMIT_PER_HOUR } from "@/agent/config";
import { getAuth } from "@/lib/supabase-server";
import Reveal from "./components/Reveal";
import ThemeToggle from "./components/ThemeToggle";
import TypingExample from "./components/TypingExample";

// ============================================================
// STRONA POWITALNA dla niezalogowanych (lekcja 11). Zalogowana osoba trafia od razu do czatu.
// Treść zmieniasz w agent/config.ts: APP_NAME, APP_TAGLINE, APP_FEATURES, LANDING_EXAMPLE, LANDING.
// Wygląd: app/globals.css, sekcja „strona powitalna”. Strona nie wywołuje modelu i nie czyta bazy.
// Bez wymyślonych opinii, liczb użytkowników, logotypów firm i cen.
// ============================================================

export default async function Landing() {
  if (await getAuth()) redirect("/chat");
  const mark = APP_NAME.slice(0, 1);
  const faq = [
    ...LANDING.pytania,
    {
      pytanie: "Czy są limity?",
      odpowiedz: `Tak, żeby koszty były pod kontrolą: do ${RATE_LIMIT_PER_HOUR} wiadomości na godzinę i ${DAILY_TOKEN_LIMIT.toLocaleString("pl-PL")} tokenów dziennie na osobę.`,
    },
  ];

  return (
    <main className="landing">
      <div className="lp-backdrop" aria-hidden>
        <span className="lp-orb lp-orb-a" />
        <span className="lp-orb lp-orb-b" />
      </div>

      <header className="lp-top">
        <span className="brand">
          <span className="brand-mark" aria-hidden>
            {mark}
          </span>
          {APP_NAME}
        </span>
        <div className="row">
          <ThemeToggle />
          <Link href="/login" className="ghost button-link">
            Zaloguj się
          </Link>
          <Link href="/login?tryb=rejestracja" className="primary button-link lp-top-cta">
            Zacznij za darmo
          </Link>
        </div>
      </header>

      {/* 1. Góra strony: nagłówek, jedno zdanie i przycisk; obok rozmowa, która pisze się sama. */}
      <section className="lp-hero">
        <div className="lp-hero-text">
          <p className="lp-eyebrow">{LANDING.etykieta}</p>
          <h1>
            {LANDING.naglowek} <span className="lp-accent">{LANDING.naglowekAkcent}</span>
          </h1>
          <p className="lp-lead">{APP_TAGLINE}</p>
          <div className="row lp-cta-row">
            <Link href="/login?tryb=rejestracja" className="primary button-link big">
              Zacznij za darmo
            </Link>
            <a href="#jak-to-dziala" className="ghost button-link big">
              Jak to działa
            </a>
          </div>
        </div>
        <TypingExample question={LANDING_EXAMPLE.pytanie} tool={LANDING_EXAMPLE.narzedzie} answer={LANDING_EXAMPLE.odpowiedz} />
      </section>

      {/* 2. Problem i rezultat: „dziś” obok „z agentem”. */}
      <Reveal className="lp-contrast" aria-label="Dziś i z agentem">
        <div className="lp-today">
          <p className="lp-tag">Dziś</p>
          <p>{LANDING.problem.dzis}</p>
        </div>
        <div className="lp-arrow" aria-hidden>
          →
        </div>
        <div className="lp-after">
          <p className="lp-tag">Z agentem</p>
          <p>{LANDING.problem.zAgentem}</p>
        </div>
      </Reveal>

      {/* 3. Trzy rzeczy, które agent potrafi: jedna duża karta i dwie mniejsze. */}
      <Reveal className="lp-section" variant="left" aria-label="Co potrafi agent">
        <h2 className="lp-h2">Co potrafi</h2>
        <div className="lp-bento">
          {APP_FEATURES.map((feature, index) => (
            <article key={feature.tytul} className={`lp-feature${index === 0 ? " lp-feature-big" : ""}`} style={{ "--i": index } as React.CSSProperties}>
              <span className="lp-num">{String(index + 1).padStart(2, "0")}</span>
              <h3>{feature.tytul}</h3>
              <p>{feature.opis}</p>
            </article>
          ))}
        </div>
      </Reveal>

      {/* 4. Jak to działa w trzech krokach. */}
      <Reveal className="lp-section" variant="zoom" id="jak-to-dziala" aria-label="Jak to działa">
        <h2 className="lp-h2">Jak to działa</h2>
        <ol className="lp-steps">
          {LANDING.kroki.map((step, index) => (
            <li key={step.tytul} style={{ "--i": index } as React.CSSProperties}>
              <span className="lp-step-dot">{index + 1}</span>
              <h3>{step.tytul}</h3>
              <p>{step.opis}</p>
            </li>
          ))}
        </ol>
      </Reveal>

      {/* 5. Dla kogo: trzy sytuacje. */}
      <Reveal className="lp-section" variant="right" aria-label="Dla kogo">
        <h2 className="lp-h2">Dla kogo</h2>
        <div className="lp-who">
          {LANDING.dlaKogo.map((item, index) => (
            <figure key={item.kto} style={{ "--i": index } as React.CSSProperties}>
              <figcaption>{item.kto}</figcaption>
              <blockquote>{item.sytuacja}</blockquote>
            </figure>
          ))}
        </div>
      </Reveal>

      {/* 6. Pytania i odpowiedzi. */}
      <Reveal className="lp-section lp-faq" aria-label="Pytania i odpowiedzi">
        <div>
          <h2 className="lp-h2">Pytania</h2>
          <p className="muted">Krótko o danych, źródłach i kosztach.</p>
        </div>
        <div className="lp-faq-list">
          {faq.map((item) => (
            <details key={item.pytanie}>
              <summary>{item.pytanie}</summary>
              <p>{item.odpowiedz}</p>
            </details>
          ))}
        </div>
      </Reveal>

      {/* 7. Dół strony: przycisk jeszcze raz i stopka. */}
      <Reveal className="lp-final" variant="zoom" aria-label="Zacznij">
        <h2>{LANDING.zachetaKoniec}</h2>
        <p>Załóż konto i kliknij pierwszy przykład w czacie. Zajmie to minutę.</p>
        <Link href="/login?tryb=rejestracja" className="button-link big lp-final-cta">
          Zacznij za darmo
        </Link>
      </Reveal>

      <footer className="lp-footer">
        <span className="brand">
          <span className="brand-mark" aria-hidden>
            {mark}
          </span>
          {APP_NAME}
        </span>
        <span className="muted small">{LANDING.etykieta}</span>
        <Link href="/login" className="small">
          Zaloguj się
        </Link>
      </footer>
    </main>
  );
}
