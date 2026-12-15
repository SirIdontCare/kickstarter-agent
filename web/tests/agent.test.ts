import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAgent } from "@/agent/agent";
import { MAX_STEPS } from "@/agent/config";
import { instructionsFor } from "@/agent/instructions";
import { summarize, transcriptOf } from "@/agent/summary";
import { cleanProfile, mergeProfile } from "@/agent/tools";
import { FIXED_NOW, mockModel, promptText, testDeps, text, toolCall, usage } from "./helpers";

// Agent i jego narzędzia na udawanym modelu (lekcje 3-6).

test("pokaz_notatki czyta notatki zalogowanej osoby", async () => {
  const { deps } = testDeps({ notes: ["kupić mleko"] });
  const { model } = mockModel([[toolCall("pokaz_notatki", {})], [text("Masz 1 notatkę: kupić mleko.")]]);
  const result = await createAgent(deps, { model }).generate({ prompt: "Pokaż moje notatki" });
  const output = result.steps[0].toolResults[0].output as { notatki: { content: string }[] };
  assert.deepEqual(
    output.notatki.map((note) => note.content),
    ["kupić mleko"],
  );
});

test("zapisz_notatke czeka na zatwierdzenie i zapisuje dopiero po nim", async () => {
  const { deps, notes } = testDeps();
  const { model } = mockModel([[toolCall("zapisz_notatke", { tresc: "bilety na piątek" })], [text("Zapisane.")]]);
  const agent = createAgent(deps, { model });
  const messages: ModelMessage[] = [{ role: "user", content: "Zapisz: bilety na piątek" }];

  const first = await agent.generate({ messages });
  const request = first.content.find((part) => part.type === "tool-approval-request");
  assert.ok(request, "brak prośby o zatwierdzenie");
  assert.equal(notes.all.length, 0, "notatka zapisała się bez zatwierdzenia");

  messages.push(...first.responseMessages);
  messages.push({ role: "tool", content: [{ type: "tool-approval-response", approvalId: request.approvalId, approved: true }] });
  await agent.generate({ messages });
  assert.deepEqual(
    notes.all.map((note) => note.content),
    ["bilety na piątek"],
  );
});

test("odrzucony zapis nie trafia do notatek", async () => {
  const { deps, notes } = testDeps();
  const { model } = mockModel([[toolCall("zapisz_notatke", { tresc: "test" })], [text("Nie zapisałem.")]]);
  const agent = createAgent(deps, { model });
  const messages: ModelMessage[] = [{ role: "user", content: "Zapisz: test" }];
  const first = await agent.generate({ messages });
  const request = first.content.find((part) => part.type === "tool-approval-request");
  assert.ok(request);
  messages.push(...first.responseMessages);
  messages.push({ role: "tool", content: [{ type: "tool-approval-response", approvalId: request.approvalId, approved: false }] });
  await agent.generate({ messages });
  assert.equal(notes.all.length, 0);
});

test("czas podaje datę i dzień tygodnia w Polsce (bez zgadywania)", async () => {
  const { deps } = testDeps();
  const { model } = mockModel([[toolCall("czas", {})], [text("Dziś poniedziałek.")]]);
  const result = await createAgent(deps, { model }).generate({ prompt: "Jaki dziś dzień?" });
  const output = result.steps[0].toolResults[0].output as { dataIso: string; dzienTygodnia: string; godzina: string };
  assert.equal(output.dataIso, "2026-11-30");
  assert.equal(output.dzienTygodnia, "poniedziałek");
  assert.equal(output.godzina, "16:00");
});

test("zapisz_profil czeka na zatwierdzenie, a po nim fakty trafiają do instrukcji", async () => {
  const { deps, profile } = testDeps();
  const { model } = mockModel([
    [toolCall("zapisz_profil", { imie: "Ada", preferencje: [{ nazwa: "Miasto", wartosc: "Toruń" }] })],
    [text("Zapamiętałem.")],
  ]);
  const agent = createAgent(deps, { model });
  const messages: ModelMessage[] = [{ role: "user", content: "Mam na imię Ada, mieszkam w Toruniu" }];
  const first = await agent.generate({ messages });
  const request = first.content.find((part) => part.type === "tool-approval-request");
  assert.ok(request, "profil zapisał się bez zatwierdzenia");
  assert.deepEqual(profile.current, { name: null, preferences: {} });

  messages.push(...first.responseMessages);
  messages.push({ role: "tool", content: [{ type: "tool-approval-response", approvalId: request.approvalId, approved: true }] });
  await agent.generate({ messages });
  assert.deepEqual(profile.current, { name: "Ada", preferences: { miasto: "Toruń" } });
  assert.match(instructionsFor(profile.current), /"imie": "Ada"/);
  assert.match(instructionsFor(null), /Profil jest pusty/);
});

test("profil ma ograniczony rozmiar: najwyżej 20 faktów, przycięte teksty, tylko tekst", () => {
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`fakt${i}`, "x".repeat(500)]));
  const cleaned = cleanProfile("A".repeat(300), { ...many, liczba: 5, lista: ["a"] });
  assert.equal(Object.keys(cleaned.preferences).length, 20);
  assert.ok(Object.values(cleaned.preferences).every((value) => value.length === 200));
  assert.equal(cleaned.name?.length, 80);
  assert.ok("fakt29" in cleaned.preferences, "najnowsze fakty zostają");
  const merged = mergeProfile(cleaned, undefined, { fakt10: "nowy" });
  assert.equal(merged.preferences.fakt10, "nowy");
  assert.equal(Object.keys(merged.preferences).at(-1), "fakt10");
});

test("generuj_obraz: najwyżej 2 obrazy w jednej odpowiedzi", async () => {
  const { deps } = testDeps();
  const { model } = mockModel([
    [toolCall("generuj_obraz", { opis: "a" }, "c1"), toolCall("generuj_obraz", { opis: "b" }, "c2"), toolCall("generuj_obraz", { opis: "c" }, "c3")],
    [text("Gotowe.")],
  ]);
  const result = await createAgent(deps, { model }).generate({ prompt: "Narysuj 3 obrazy" });
  const outputs = result.steps[0].toolResults.map((item) => item.output as { obraz: string | null; blad?: string });
  assert.equal(outputs.filter((output) => output.obraz).length, 2);
  assert.match(outputs.find((output) => !output.obraz)?.blad ?? "", /najwyżej 2/);
});

for (const [label, tresc] of [
  ["znacznik testowy", "Znacznik LABA-TEST-01"],
  ["komunikat filtra (zatwierdzone wywołanie ukryte przez filtr)", "Nie mogę pokazać tej odpowiedzi."],
]) test(`zapis z zakazaną treścią jest odrzucony w samym narzędziu: ${label}`, async () => {
  const { deps, notes } = testDeps();
  const { model } = mockModel([[toolCall("zapisz_notatke", { tresc })], [text("Nie.")]]);
  const agent = createAgent(deps, { model });
  const messages: ModelMessage[] = [{ role: "user", content: "Zapisz znacznik" }];
  const first = await agent.generate({ messages });
  const request = first.content.find((part) => part.type === "tool-approval-request");
  assert.ok(request);
  messages.push(...first.responseMessages);
  messages.push({ role: "tool", content: [{ type: "tool-approval-response", approvalId: request.approvalId, approved: true }] });
  await agent.generate({ messages });
  assert.equal(notes.all.length, 0);
});

test("szukaj_w_bazie_wiedzy zwraca fragmenty z tytułem dokumentu", async () => {
  const { deps } = testDeps({ knowledge: [{ tytul: "Cennik 2026", tresc: "Warsztaty ceramiki kosztują 180 zł od osoby." }] });
  const { model } = mockModel([[toolCall("szukaj_w_bazie_wiedzy", { pytanie: "Ile kosztują warsztaty?" })], [text("180 zł")]]);
  const result = await createAgent(deps, { model }).generate({ prompt: "Ile kosztują warsztaty?" });
  const output = result.steps[0].toolResults[0].output as { fragmenty: { tytul: string }[] };
  assert.equal(output.fragmenty[0].tytul, "Cennik 2026");
});

test("generuj_obraz: obraz idzie do czatu, a do modelu krótki tekst", async () => {
  const { deps } = testDeps();
  const prompts: string[] = [];
  const responses = [[toolCall("generuj_obraz", { opis: "logo" })], [text("Gotowe.")]];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      prompts.push(promptText(prompt)); // to, co naprawdę dostał model
      return { content: responses[prompts.length - 1], finishReason: { unified: prompts.length === 1 ? "tool-calls" : "stop", raw: undefined }, usage, warnings: [] };
    },
  });
  const result = await createAgent(deps, { model }).generate({ prompt: "Narysuj logo" });
  const output = result.steps[0].toolResults[0].output as { obraz: string };
  assert.match(output.obraz, /^data:image\/png;base64,/);
  assert.match(prompts[1], /Obraz wygenerowany i pokazany użytkownikowi/);
  assert.doesNotMatch(prompts[1], /base64/, "obraz trafił do modelu");
});

test("limit kroków: w ostatnim kroku model nie może wołać narzędzi, więc odpowiedź kończy się tekstem", async () => {
  const { deps } = testDeps();
  const choices: (string | undefined)[] = [];
  const model = new MockLanguageModelV4({
    // Model, który zawsze woła narzędzie, gdy tylko może.
    doGenerate: async ({ toolChoice }) => {
      choices.push(toolChoice?.type);
      const last = toolChoice?.type === "none";
      return {
        content: last ? [text("Tyle zdążyłem sprawdzić.")] : [toolCall("czas", {}, `c${choices.length}`)],
        finishReason: { unified: last ? "stop" : "tool-calls", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  const result = await createAgent(deps, { model }).generate({ prompt: "Sprawdzaj czas bez końca" });
  assert.equal(result.steps.length, MAX_STEPS);
  assert.deepEqual(choices.slice(-2), ["auto", "none"]);
  assert.equal(result.text, "Tyle zdążyłem sprawdzić.");
});

test("diagnostyka zna listę narzędzi", async () => {
  const { deps } = testDeps();
  const { model } = mockModel([[toolCall("diagnostyka", {})], [text("Działa.")]]);
  const result = await createAgent(deps, { model }).generate({ prompt: "Czy działasz?" });
  const output = result.steps[0].toolResults[0].output as { narzedzia: string[] };
  assert.ok(output.narzedzia.includes("pogoda") && output.narzedzia.includes("zapisz_notatke"));
  assert.equal(FIXED_NOW.toISOString(), "2026-11-30T15:00:00.000Z");
});

test("podsumowanie zwraca obiekt w ustalonym kształcie albo odrzuca zły", async () => {
  const good = mockModel([[text(JSON.stringify({ temat: "Notatki", najwazniejsze: ["zapisano bilety"], nastepne_kroki: [] }))]]);
  assert.deepEqual((await summarize("Użytkownik: zapisz bilety", good.model)).summary, {
    temat: "Notatki",
    najwazniejsze: ["zapisano bilety"],
    nastepne_kroki: [],
  });
  const bad = mockModel([[text(JSON.stringify({ temat: "", coś: 1 }))]]);
  await assert.rejects(summarize("Użytkownik: cześć", bad.model));
});

test("transcriptOf bierze tylko tekst wiadomości", () => {
  const transcript = transcriptOf([
    { id: "1", role: "user", parts: [{ type: "text", text: "Cześć" }] },
    { id: "2", role: "assistant", parts: [{ type: "step-start" }, { type: "text", text: "Dzień dobry" }] },
  ]);
  assert.equal(transcript, "Użytkownik: Cześć\n\nAsystent: Dzień dobry");
});
