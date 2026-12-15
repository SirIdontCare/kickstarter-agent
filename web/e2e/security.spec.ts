import { expect, test } from "@playwright/test";

// Ochrona bez logowania (lekcja 7): strony aplikacji i endpointy nie wpuszczają obcych.

test("strona aplikacji bez logowania przenosi na logowanie", async ({ page }) => {
  for (const path of ["/chat", "/misje", "/plan", "/admin/dashboard"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});

// Każdy endpoint poza /api/health odmawia bez logowania (albo bez sekretu automatu), zanim dotknie bazy i modelu.
// Nowy endpoint dopisz tutaj: test pilnuje, żeby przyszła zmiana nie zdjęła po cichu bramki.
const CHAT_ID = "00000000-0000-4000-8000-000000000000";
const PROTECTED: [method: "GET" | "POST" | "DELETE", path: string][] = [
  ["POST", "/api/chat"],
  ["GET", "/api/chats"],
  ["GET", `/api/chats/${CHAT_ID}`],
  ["DELETE", `/api/chats/${CHAT_ID}`],
  ["GET", "/api/me"],
  ["GET", "/api/profile"],
  ["DELETE", "/api/profile"],
  ["GET", "/api/missions"],
  ["POST", "/api/missions/run"],
  ["POST", "/api/summary"],
  ["POST", "/api/triage"],
  ["GET", "/api/knowledge"],
  ["POST", "/api/knowledge"],
  ["DELETE", "/api/knowledge/1"],
  ["GET", "/api/briefings"],
  ["POST", "/api/briefings/run"],
  ["GET", "/api/admin/dashboard"],
  ["GET", "/api/admin/security"],
  ["GET", "/api/cron/morning"],
  ["POST", "/api/webhook"],
  ["GET", "/api/billing"],
  ["POST", "/api/billing/checkout"],
  ["POST", "/api/billing/portal"],
  ["POST", "/api/billing/webhook"],
];

test("każdy endpoint bez logowania albo sekretu: 401 i komunikat po polsku, bez modelu", async ({ request }) => {
  for (const [method, path] of PROTECTED) {
    const response = await request.fetch(path, { method, data: method === "POST" ? { id: "x", messages: [] } : undefined });
    expect(response.status(), `${method} ${path}`).toBe(401);
    const body = await response.json();
    expect(typeof body.error, `${method} ${path}`).toBe("string");
  }
});

test("/api/health odpowiada i nie pokazuje wartości kluczy", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBe(true);
  const text = await response.text();
  expect(text).not.toMatch(/sk-or-|sk_(?:live|test)_|whsec_|eyJ[A-Za-z0-9_-]{20,}/); // ani kluczy OpenRouter i Stripe, ani tokenu JWT
});
