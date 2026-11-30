import { ImageResponse } from "next/og";
import { APP_NAME, APP_TAGLINE } from "@/agent/config";

// Podgląd linku (lekcja 11): obraz 1200×630 z nazwą i jednym zdaniem opisu.
// Pełny adres obrazka bierze się z metadataBase (NEXT_PUBLIC_SITE_URL w app/layout.tsx).

export const alt = APP_NAME;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 80,
          background: "linear-gradient(135deg, #1c2a6b 0%, #2f5bea 100%)",
          color: "white",
        }}
      >
        <div style={{ fontSize: 84, fontWeight: 700 }}>{APP_NAME}</div>
        <div style={{ fontSize: 36, marginTop: 24, opacity: 0.9, maxWidth: 1000 }}>{APP_TAGLINE}</div>
      </div>
    ),
    size,
  );
}
