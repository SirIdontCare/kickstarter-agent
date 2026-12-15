"use client";

import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// ============================================================
// ODPOWIEDŹ AGENTA Z FORMATOWANIEM. Modele piszą w Markdownie: **pogrubienie**, listy,
// linki, tabele. Bez tego czat pokazywałby gwiazdki i myślniki.
// react-markdown nie wykonuje HTML-a z odpowiedzi modelu (domyślnie go pomija), więc
// tekst od modelu nie wstawi do strony skryptu ani ramki z obcej strony.
// ============================================================

const components: Components = {
  // Linki z odpowiedzi otwierają się w nowej karcie, bez dostępu do tej strony.
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  // Szeroka tabela przewija się w bok zamiast rozpychać czat na telefonie.
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
};

/** className: wygląd pojemnika (domyślnie dymek odpowiedzi w czacie). */
export default function Markdown({ text, className = "bubble md" }: { text: string; className?: string }) {
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
