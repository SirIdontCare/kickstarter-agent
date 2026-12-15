import { defineConfig, devices } from "@playwright/test";

// ============================================================
// TESTY E2E (Playwright): prawdziwa przeglądarka otwiera aplikację i klika jak człowiek.
// Uruchom: npm run e2e  (pierwszy raz: npx playwright install chromium).
// Playwright sam uruchamia aplikację (npm run dev na porcie 3210) albo używa już działającej.
// Potrzebny web/.env.local jak do npm run dev. Testy nie logują się i nie pytają modelu: 0 zł.
// Raport po testach: npx playwright show-report.
// Bez Chromium z Playwright: E2E_CHANNEL=chrome (albo msedge) użyje przeglądarki z komputera.
// ============================================================

const PORT = Number(process.env.E2E_PORT ?? 3210);
const channel = process.env.E2E_CHANNEL || undefined;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", locale: "pl-PL" },
  projects: [
    { name: "komputer", use: { ...devices["Desktop Chrome"], channel } },
    { name: "telefon", use: { ...devices["Pixel 7"], channel } },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
