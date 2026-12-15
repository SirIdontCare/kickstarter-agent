import { expect, test } from "@playwright/test";

// Ochrona bez logowania (lekcja 7): strony aplikacji i endpointy nie wpuszczają obcych.

test("strona aplikacji bez logowania przenosi na logowanie", async ({ page }) => {
  for (const path of ["/chat", "/misje", "/admin/dashboard"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test("endpoint czatu bez logowania: 401 i komunikat po polsku, bez modelu", async ({ request }) => {
  const response = await request.post("/api/chat", { data: { id: "x", messages: [] } });
  expect(response.status()).toBe(401);
  const body = await response.json();
  expect(typeof body.error).toBe("string");
  expect(body.error.length).toBeGreaterThan(5);
});

test("/api/health odpowiada i nie pokazuje wartości kluczy", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBe(true);
  const text = await response.text();
  expect(text).not.toMatch(/sk-or-|eyJ[A-Za-z0-9_-]{20,}/); // ani klucza OpenRouter, ani tokenu JWT
});
