"use client";

import { useEffect, useRef, useState } from "react";

// Sekcja strony powitalnej, która płynnie wchodzi przy przewijaniu (lekcja 11).
// variant mówi, skąd wjeżdża: "up", "left", "right", "zoom". Animujemy tylko przesunięcie
// i przezroczystość (globals.css: .reveal). Bez JavaScriptu i przy ograniczonych animacjach
// sekcja jest widoczna od razu.

type Props = {
  as?: "section" | "div" | "footer";
  variant?: "up" | "left" | "right" | "zoom";
  className?: string;
  id?: string;
  "aria-label"?: string;
  children: React.ReactNode;
};

export default function Reveal({ as: Tag = "section", variant = "up", className = "", children, ...rest }: Props) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <Tag ref={ref as never} className={`reveal reveal-${variant}${shown ? " in" : ""} ${className}`.trim()} {...rest}>
      {children}
    </Tag>
  );
}
