import type { Metadata, Viewport } from "next";
import { APP_NAME, APP_TAGLINE } from "@/agent/config";
import "./globals.css";

// Adres aplikacji (NEXT_PUBLIC_SITE_URL) daje pełne adresy obrazka podglądu linku (lekcja 11).
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: APP_TAGLINE,
  openGraph: { title: APP_NAME, description: APP_TAGLINE, type: "website", locale: "pl_PL" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5f7" },
    { media: "(prefers-color-scheme: dark)", color: "#111318" },
  ],
};

// Motyw ustawiamy PRZED pierwszym malowaniem strony, więc nie mignie złym kolorem.
// Wybór jest w localStorage („motyw”: jasny/ciemny); bez wyboru: ustawienie systemu.
// Klasa "js" mówi CSS-owi, że działa JavaScript: dopiero wtedy sekcje strony powitalnej
// czekają ukryte na swoją animację (bez JavaScriptu wszystko jest widoczne od razu).
const THEME_SCRIPT = `(function(){document.documentElement.classList.add("js");try{var m=localStorage.getItem("motyw");var d=m?m==="ciemny":matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.dataset.theme=d?"dark":"light";}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
