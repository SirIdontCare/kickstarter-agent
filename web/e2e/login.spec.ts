import { expect, test } from "@playwright/test";

// Logowanie: bez prawdziwego konta, tylko to, co dzieje się w przeglądarce.

test("zakładki zmieniają przycisk, a Google ma własny przycisk z logo", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("tab", { name: "Mam konto" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Zaloguj się" })).toBeVisible();
  await page.getByRole("tab", { name: "Nowe konto" }).click();
  await expect(page.getByRole("button", { name: "Załóż konto" })).toBeVisible();
  const google = page.getByRole("button", { name: "Kontynuuj z Google" });
  await expect(google).toBeVisible();
  await expect(google.locator("svg")).toHaveCount(1);
});

test("formularz nie wyśle pustego e-maila ani za krótkiego hasła", async ({ page }) => {
  await page.goto("/login");
  const email = page.getByLabel("E-mail");
  const password = page.getByLabel(/Hasło/);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  expect(await email.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await email.fill("ada@example.com");
  await password.fill("krotkie");
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  expect(await password.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
  await expect(page).toHaveURL(/\/login/);
});

test("formularz jest na środku ekranu, a link prowadzi na stronę główną", async ({ page }) => {
  await page.goto("/login");
  const card = await page.locator(".login-card").boundingBox();
  const viewport = page.viewportSize();
  expect(card && viewport).toBeTruthy();
  if (card && viewport && card.height < viewport.height) {
    const middle = card.y + card.height / 2;
    expect(Math.abs(middle - viewport.height / 2)).toBeLessThan(viewport.height * 0.15);
  }
  await page.getByRole("link", { name: "← Strona główna" }).click();
  await expect(page).toHaveURL(/\/$/);
});
