"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { APP_NAME } from "@/agent/config";
import { supabaseBrowser } from "@/lib/supabase-browser";
import ThemeToggle from "./ThemeToggle";

// Wspólna rama stron aplikacji: nawigacja, zalogowana osoba, motyw, wylogowanie.
// Linki administratora widzi tylko administrator (ADMIN_EMAILS, sprawdzane na serwerze);
// same strony i ich dane i tak sprawdzają uprawnienia osobno.

const LINKS = [
  { href: "/chat", label: "Czat" },
  { href: "/misje", label: "Misje" },
  { href: "/triage", label: "Triage" },
  { href: "/baza-wiedzy", label: "Baza wiedzy" },
  { href: "/profil", label: "Profil" },
];

const ADMIN_LINKS = [
  { href: "/raporty", label: "Raporty" },
  { href: "/admin/security", label: "Bezpieczeństwo" },
  { href: "/admin/dashboard", label: "Dashboard" },
];

export default function AppShell({ email, isAdmin, children }: { email: string; isAdmin: boolean; children: React.ReactNode }) {
  const pathname = usePathname();

  async function logout() {
    await supabaseBrowser()
      .auth.signOut()
      .catch(() => null);
    window.location.assign("/login");
  }

  const link = ({ href, label }: { href: string; label: string }) => (
    <Link key={href} href={href} className={`nav-link${pathname.startsWith(href) ? " active" : ""}`}>
      {label}
    </Link>
  );

  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/chat" className="brand">
          {APP_NAME}
        </Link>
        <nav className="nav" aria-label="Nawigacja">
          {LINKS.map(link)}
          {isAdmin && <span className="nav-sep" aria-hidden />}
          {isAdmin && ADMIN_LINKS.map(link)}
        </nav>
        <div className="account">
          <span className="small muted" title={email}>
            {email}
          </span>
          <ThemeToggle />
          <button type="button" className="ghost" onClick={logout}>
            Wyloguj
          </button>
        </div>
      </header>
      <div className="shell-content">{children}</div>
    </div>
  );
}
