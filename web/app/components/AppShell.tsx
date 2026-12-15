"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { APP_NAME } from "@/agent/config";
import { supabaseBrowser } from "@/lib/supabase-browser";
import ThemeToggle from "./ThemeToggle";

// Wspólna rama stron aplikacji: nawigacja, zalogowana osoba, motyw, wylogowanie.
// Linki administratora widzi tylko administrator (ADMIN_EMAILS, sprawdzane na serwerze);
// same strony i ich dane i tak sprawdzają uprawnienia osobno.
// Zakładka „Plan” jest tylko wtedy, gdy włączono moduł płatności (lib/billing.ts).

const LINKS = [
  { href: "/chat", label: "Czat" },
  { href: "/misje", label: "Misje" },
  { href: "/triage", label: "Triage" },
  { href: "/baza-wiedzy", label: "Baza wiedzy" },
  { href: "/profil", label: "Profil" },
];

const PLAN_LINK = { href: "/plan", label: "Plan" };

const ADMIN_LINKS = [
  { href: "/raporty", label: "Raporty" },
  { href: "/admin/security", label: "Bezpieczeństwo" },
  { href: "/admin/dashboard", label: "Dashboard" },
];

type Props = { email: string; isAdmin: boolean; billing?: boolean; children: React.ReactNode };

export default function AppShell({ email, isAdmin, billing = false, children }: Props) {
  const pathname = usePathname();
  // Na telefonie menu jest zwinięte pod jednym przyciskiem (na komputerze widać je zawsze).
  const [menuOpen, setMenuOpen] = useState(false);
  const links = billing ? [...LINKS, PLAN_LINK] : LINKS;
  const current = [...links, ...ADMIN_LINKS].find(({ href }) => pathname.startsWith(href))?.label ?? "Menu";

  async function logout() {
    await supabaseBrowser()
      .auth.signOut()
      .catch(() => null);
    window.location.assign("/login");
  }

  const link = ({ href, label }: { href: string; label: string }) => (
    <Link
      key={href}
      href={href}
      className={`nav-link${pathname.startsWith(href) ? " active" : ""}`}
      onClick={() => setMenuOpen(false)}
    >
      {label}
    </Link>
  );

  return (
    <div className="shell">
      <header className={`topbar${menuOpen ? " open" : ""}`}>
        <Link href="/chat" className="brand">
          <span className="brand-mark" aria-hidden>
            {APP_NAME.slice(0, 1)}
          </span>
          {APP_NAME}
        </Link>
        <button
          type="button"
          className="ghost menu-button"
          aria-expanded={menuOpen}
          aria-controls="app-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {current} <span aria-hidden>{menuOpen ? "✕" : "☰"}</span>
        </button>
        <div className="menu" id="app-menu">
          <nav className="nav" aria-label="Nawigacja">
            {links.map(link)}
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
        </div>
      </header>
      <div className="shell-content">{children}</div>
    </div>
  );
}
