// Wywołuje endpoint porannego briefingu z sekretem CRON_SECRET z .env.local (lekcja 9).
//   npm run briefing:test   → http://localhost:3000
//   npm run briefing:prod   → adres z APP_URL w .env.local (Twoja aplikacja na Vercel)
// Sekretu nie wypisujemy. Pokazujemy status odpowiedzi i jej treść.

try {
  process.loadEnvFile(".env.local");
} catch {
  // brak pliku: zostają zmienne środowiska
}

const prod = process.argv.includes("--prod");
const base = prod ? process.env.APP_URL : "http://localhost:3000";
if (!base) {
  console.error("Brak APP_URL w .env.local (adres aplikacji na Vercel, np. https://moja-aplikacja.vercel.app).");
  process.exit(1);
}
if (!process.env.CRON_SECRET) {
  console.error("Brak CRON_SECRET w .env.local.");
  process.exit(1);
}

const response = await fetch(new URL("/api/cron/morning", base), {
  headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
});
console.log(`Status: ${response.status}`);
console.log(await response.text());
