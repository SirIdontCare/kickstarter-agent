import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Obrazy tylko z tej aplikacji (data: i blob: to zdjęcia w czacie i obrazy z narzędzia generuj_obraz).
  // Druga warstwa ochrony przed wysłaniem danych obrazkiem z obcego adresu (zob. app/components/Markdown.tsx).
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "img-src 'self' data: blob:" }] }];
  },
};

export default nextConfig;
