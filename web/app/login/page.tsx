import Link from "next/link";
import { APP_NAME, APP_TAGLINE } from "@/agent/config";
import LoginForm from "../components/LoginForm";

export const metadata = { title: "Logowanie" };

// ?tryb=rejestracja otwiera od razu zakładkę „Nowe konto” (przycisk „Zacznij za darmo” na landingu).
// ?blad=google: powrót z nieudanego logowania przez Google.

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  return (
    <main className="login-page">
      <div className="login-box">
        <div className="card login-card">
          <Link href="/" className="brand login-brand">
            <span className="brand-mark" aria-hidden>
              {APP_NAME.slice(0, 1)}
            </span>
            {APP_NAME}
          </Link>
          <p className="muted">{APP_TAGLINE}</p>
          <LoginForm initialMode={params.tryb === "rejestracja" ? "signup" : "login"} googleFailed={params.blad === "google"} />
        </div>
        <Link href="/" className="back-link">
          ← Strona główna
        </Link>
      </div>
    </main>
  );
}
