import { ImageResponse } from "next/og";

// Ikona aplikacji (lekcja 11), wygenerowana kodem. Zmień literę i kolor na swoje.

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#2f5bea",
          color: "white",
          fontSize: 42,
          fontWeight: 700,
          borderRadius: 14,
        }}
      >
        A
      </div>
    ),
    size,
  );
}
