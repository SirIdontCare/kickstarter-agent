"use client";

import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase-browser";

// Logowanie i zakładanie konta (lekcja 7): e-mail i hasło albo konto Google.
// Logowanie przez Google działa po skonfigurowaniu dostawcy Google w Supabase
// (Authentication → Sign In / Providers → Google). Bez tego działa e-mail i hasło.

type Mode = "login" | "signup";

export default function LoginForm({ initialMode, googleFailed }: { initialMode: Mode; googleFailed: boolean }) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(googleFailed ? "Logowanie przez Google się nie udało. Spróbuj ponownie." : "");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const auth = supabaseBrowser().auth;
      const { data, error } =
        mode === "login" ? await auth.signInWithPassword({ email, password }) : await auth.signUp({ email, password });
      if (error) {
        setMessage(polishAuthError(error.message));
      } else if (!data.session) {
        // Konto założone, ale Supabase czeka na kliknięcie linku z e-maila.
        setMessage("Sprawdź skrzynkę i kliknij link potwierdzający, a potem zaloguj się.");
      } else {
        window.location.assign("/chat"); // pełne przeładowanie: serwer widzi już nową sesję
        return;
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Nie udało się połączyć z Supabase.");
    }
    setBusy(false);
  }

  async function google() {
    setBusy(true);
    setMessage("");
    try {
      // Przeglądarka przechodzi do Google, a potem wraca na /auth/callback tej samej aplikacji.
      const { error } = await supabaseBrowser().auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (!error) return;
      setMessage("Nie udało się rozpocząć logowania przez Google. Czy dostawca Google jest włączony w Supabase?");
    } catch {
      setMessage("Nie udało się połączyć z Supabase.");
    }
    setBusy(false);
  }

  return (
    <form className="login-form" onSubmit={submit}>
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>
          Zaloguj się
        </button>
        <button type="button" role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>
          Załóż konto
        </button>
      </div>
      <label>
        E-mail
        <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        Hasło (minimum 8 znaków)
        <input
          type="password"
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Chwileczkę…" : mode === "login" ? "Zaloguj się" : "Załóż konto"}
      </button>
      <button type="button" className="ghost" onClick={google} disabled={busy}>
        Zaloguj się przez Google
      </button>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
    </form>
  );
}

function polishAuthError(message: string): string {
  if (/invalid login credentials/i.test(message)) return "Nieprawidłowy e-mail albo hasło.";
  if (/already registered/i.test(message)) return "Takie konto już istnieje. Zaloguj się.";
  if (/email not confirmed/i.test(message)) return "Najpierw potwierdź adres e-mail linkiem ze skrzynki.";
  if (/password/i.test(message)) return "Hasło nie spełnia wymagań (minimum 8 znaków).";
  return message;
}
