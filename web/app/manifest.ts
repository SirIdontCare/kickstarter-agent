import type { MetadataRoute } from "next";
import { APP_NAME, APP_TAGLINE } from "@/agent/config";

// Manifest aplikacji (lekcja 11): nazwa, adres startowy, kolory i ikona. Bez trybu offline.

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: APP_NAME.slice(0, 12),
    description: APP_TAGLINE,
    start_url: "/chat",
    display: "standalone",
    background_color: "#f4f5f7",
    theme_color: "#2f5bea",
    icons: [{ src: "/icon", sizes: "64x64", type: "image/png" }],
  };
}
