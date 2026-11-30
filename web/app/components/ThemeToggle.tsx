"use client";

import { useEffect, useState } from "react";

// Przełącznik motywu jasny/ciemny (lekcja 11). Wybór zostaje po odświeżeniu (localStorage).

export default function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);

  useEffect(() => {
    setDark(document.documentElement.dataset.theme === "dark");
  }, []);

  function toggle() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    try {
      localStorage.setItem("motyw", next ? "ciemny" : "jasny");
    } catch {
      // tryb prywatny bez localStorage: motyw działa do odświeżenia
    }
  }

  return (
    <button type="button" className="ghost theme-toggle" onClick={toggle} aria-label="Przełącz motyw jasny/ciemny" title="Motyw">
      {dark === null ? "◐" : dark ? "☀︎" : "☾"}
    </button>
  );
}
