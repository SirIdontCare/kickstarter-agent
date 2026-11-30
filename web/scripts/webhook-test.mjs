// Wysyła testowe zdarzenie na http://localhost:3000/api/webhook z sekretem WEBHOOK_SECRET (lekcja 9).
//   npm run webhook:test             → poprawne zdarzenie (drugi raz: „powtorka”)
//   npm run webhook:test:bad-secret  → zły sekret (ma być 401)
//   npm run webhook:test:bad-data    → zdarzenie bez pola type (ma być 400)
// Sekretu nie wypisujemy.

try {
  process.loadEnvFile(".env.local");
} catch {
  // brak pliku: zostają zmienne środowiska
}

const mode = process.argv[2] ?? "ok";
const secret = mode === "bad-secret" ? "zly-sekret" : process.env.WEBHOOK_SECRET;
if (!secret) {
  console.error("Brak WEBHOOK_SECRET w .env.local.");
  process.exit(1);
}

const event = {
  event_id: "evt-101",
  type: "nowa_opinia",
  data: {
    klient: "Irena Sowa",
    ocena: 2,
    tresc: "Kurs był ciekawy, ale kubek pękł po tygodniu i nikt nie odpisał na moją reklamację.",
  },
};
if (mode === "bad-data") delete event.type;

const response = await fetch("http://localhost:3000/api/webhook", {
  method: "POST",
  headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
  body: JSON.stringify(event),
});
console.log(`Status: ${response.status}`);
console.log(await response.text());
