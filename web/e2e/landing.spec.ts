import { expect, test } from "@playwright/test";
import { APP_NAME, LANDING, LANDING_EXAMPLE } from "@/agent/config";

// Strona powitalna (lekcja 11): to, co widzi osoba przed zalogowaniem.

test("nagłówek, przycisk „Zacznij za darmo” bez przewijania i nic nie wystaje w bok", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toContainText(LANDING.naglowek);
  await expect(page.getByRole("link", { name: "Zacznij za darmo" }).first()).toBeInViewport();
  await expect(page.locator(".lp-top .brand")).toContainText(APP_NAME);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("przykład rozmowy pisze się sam i kończy pełną odpowiedzią", async ({ page }) => {
  await page.goto("/");
  const example = page.locator(".typing-body");
  await expect(example).toContainText(LANDING_EXAMPLE.pytanie, { timeout: 10_000 });
  await expect(example).toContainText(LANDING_EXAMPLE.odpowiedz.slice(-25), { timeout: 15_000 });
});

test("ograniczone animacje: przykład i wszystkie sekcje widać od razu", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".typing-body")).toContainText(LANDING_EXAMPLE.odpowiedz.slice(-25), { timeout: 1000 });
  const hidden = await page.locator(".reveal").evaluateAll((sections) => sections.filter((el) => getComputedStyle(el).opacity !== "1").length);
  expect(hidden).toBe(0);
});

test("sekcje wchodzą przy przewijaniu, a pytania rozwijają się po kliknięciu", async ({ page }) => {
  await page.goto("/");
  const faq = page.getByLabel("Pytania i odpowiedzi");
  await faq.scrollIntoViewIfNeeded();
  await expect(faq).toHaveCSS("opacity", "1");
  await faq.getByText("Czy są limity?").click();
  await expect(faq.getByText(/wiadomości na godzinę/)).toBeVisible();
});

test("„Zacznij za darmo” otwiera zakładanie konta", async ({ page }) => {
  await page.goto("/");
  await page.locator(".lp-hero").getByRole("link", { name: "Zacznij za darmo" }).click();
  await expect(page).toHaveURL(/\/login\?tryb=rejestracja/);
  await expect(page.getByRole("tab", { name: "Nowe konto" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Załóż konto" })).toBeVisible();
});

test("wybrany motyw zostaje po odświeżeniu strony", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Przełącz motyw jasny/ciemny" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
