import Link from "next/link";
import { redirect } from "next/navigation";
import { APP_FEATURES, APP_NAME, APP_TAGLINE, LANDING_EXAMPLE } from "@/agent/config";
import { getAuth } from "@/lib/supabase-server";
import ThemeToggle from "./components/ThemeToggle";

// Strona powitalna dla niezalogowanych (lekcja 11). Zalogowana osoba trafia od razu do czatu.
// Treść zmieniasz w agent/config.ts: nazwa, opis, trzy funkcje i przykład.
// Bez wymyślonych opinii, liczb użytkowników i logotypów firm.

export default async function Landing() {
  if (await getAuth()) redirect("/chat");
  return (
    <main className="landing">
      <header className="landing-top">
        <strong className="brand">{APP_NAME}</strong>
        <div className="row">
          <ThemeToggle />
          <Link href="/login" className="ghost button-link">
            Zaloguj się
          </Link>
        </div>
      </header>

      <section className="hero">
        <h1>{APP_NAME}</h1>
        <p className="lead">{APP_TAGLINE}</p>
        <Link href="/login?tryb=rejestracja" className="primary button-link big">
          Zacznij za darmo
        </Link>
      </section>

      <section className="features" aria-label="Co potrafi agent">
        {APP_FEATURES.map((feature) => (
          <article key={feature.tytul} className="card">
            <h2>{feature.tytul}</h2>
            <p className="muted">{feature.opis}</p>
          </article>
        ))}
      </section>

      <section className="example card" aria-label="Przykład">
        <p className="label">Przykład</p>
        <p className="bubble user-bubble">{LANDING_EXAMPLE.pytanie}</p>
        <p className="bubble">{LANDING_EXAMPLE.odpowiedz}</p>
      </section>
    </main>
  );
}
