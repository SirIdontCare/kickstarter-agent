"use client";

import { useState } from "react";
import { NETWORK_ERROR } from "@/lib/api-client";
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
      // TypeError = przeglądarka nie dostała odpowiedzi (np. brak internetu); inne błędy mają już polski opis.
      setMessage(error instanceof TypeError ? NETWORK_ERROR : error instanceof Error ? error.message : "Nie udało się połączyć z Supabase.");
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
      <div className="tabs" role="tablist" aria-label="Logowanie albo nowe konto">
        <button type="button" role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>
          Mam konto
        </button>
        <button type="button" role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>
          Nowe konto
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
      <p className="or" aria-hidden>
        albo
      </p>
      <button type="button" className="ghost google-button" onClick={google} disabled={busy}>
        <GoogleIcon />
        Kontynuuj z Google
      </button>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
    </form>
  );
}

/** Logo Google na przycisku logowania (zgodnie z wytycznymi Google dla przycisków „Sign in with Google”). */
function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden focusable="false">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.2-.1-2.3-.4-3.5z" />
    </svg>
  );
}

function polishAuthError(message: string): string {
  if (/invalid login credentials/i.test(message)) return "Nieprawidłowy e-mail albo hasło.";
  if (/already registered/i.test(message)) return "Takie konto już istnieje. Zaloguj się.";
  if (/email not confirmed/i.test(message)) return "Najpierw potwierdź adres e-mail linkiem ze skrzynki.";
  if (/password/i.test(message)) return "Hasło nie spełnia wymagań (minimum 8 znaków).";
  return message;
}
