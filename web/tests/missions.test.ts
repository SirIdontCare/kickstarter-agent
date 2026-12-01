import assert from "node:assert/strict";
import { test } from "node:test";
import { MISSIONS, MissionInputError, validateMissionInput, type MissionContext } from "@/agent/missions";
import { MockLanguageModelV4 } from "ai/test";
import type { Comparison, Report } from "@/agent/missions";
import { ResearchError, webResearcher, type ResearchResult } from "@/agent/research";
import { mockModel, text, usage } from "./helpers";

// Misje z lekcji 8: wyszukiwanie podmieniamy na gotowe notatki i źródła, model na atrapę.

const research = (zrodla = 2): ResearchResult => ({
  notatki: "Notatki z wyszukiwania.",
  zrodla: Array.from({ length: zrodla }, (_, i) => ({ nr: i + 1, tytul: `Strona ${i + 1}`, url: `https://example.com/${i + 1}` })),
  usage: { inputTokens: 100, outputTokens: 20 },
});

const mission = (id: string) => MISSIONS.find((item) => item.id === id)!;

test("raport: źródła tylko z wyszukiwania, fakt bez prawdziwego źródła wypada", async () => {
  const { model } = mockModel([
    [
      text(
        JSON.stringify({
          podsumowanie: "Trzy zdania.",
          fakty: [
            { tekst: "Fakt ze źródłem", zrodla: [1, 7] },
            { tekst: "Fakt z wymyślonym źródłem", zrodla: [9] },
          ],
          wnioski: ["Wniosek"],
          nieustalone: ["Ceny na 2027"],
        }),
      ),
    ],
  ]);
  const ctx: MissionContext = { research: async () => research(), model };
  const { wynik, usage } = await mission("raport").run({ temat: "Kawiarnie" }, ctx);
  const report = wynik as Report;
  assert.deepEqual(report.fakty, [{ tekst: "Fakt ze źródłem", zrodla: [1] }]);
  assert.equal(report.zrodla.length, 2);
  assert.equal(report.temat, "Kawiarnie");
  assert.equal(usage.inputTokens, 110); // wyszukiwanie + ułożenie w pola
});

test("porównanie: tabela zawsze kryteria × firmy, braki jako „brak danych”", async () => {
  const { model } = mockModel([
    [text(JSON.stringify({ tabela: [["10 zł", "", "12 zł"], ["tak", "nie", "tak"]], rekomendacja: "Najlepszy wybór, jeśli zależy Ci na cenie: A", uzasadnienie: "Najtańszy." }))],
  ]);
  const ctx: MissionContext = { research: async () => research(), model };
  const { wynik } = await mission("porownanie").run({ firma1: "A", firma2: "B", firma3: "C", kryteria: "cena, darmowy plan" }, ctx);
  const data = wynik as Comparison;
  assert.deepEqual(data.tabela, [["10 zł", "brak danych", "12 zł"], ["tak", "nie", "tak"]]);
  assert.ok(data.rekomendacja?.startsWith("Najlepszy wybór"));
});

test("porównanie: przy zbyt wielu brakach nie ma rekomendacji", async () => {
  const { model } = mockModel([[text(JSON.stringify({ tabela: [["brak danych", "brak danych", "x"]], rekomendacja: "A", uzasadnienie: "?" }))]]);
  const ctx: MissionContext = { research: async () => research(), model };
  const { wynik } = await mission("porownanie").run({ firma1: "A", firma2: "B", firma3: "C", kryteria: "cena, wsparcie" }, ctx);
  assert.equal((wynik as Comparison).rekomendacja, null);
});

test("porównanie: zła liczba kryteriów to błąd danych (bez wywołania modelu)", async () => {
  let called = false;
  const ctx: MissionContext = { research: async () => ((called = true), research()) };
  await assert.rejects(mission("porownanie").run({ firma1: "A", firma2: "B", firma3: "C", kryteria: "cena" }, ctx), MissionInputError);
  assert.equal(called, false);
});

test("walidacja formularza misji", () => {
  assert.throws(() => validateMissionInput(mission("raport"), {}), MissionInputError);
  assert.throws(() => validateMissionInput(mission("raport"), { temat: "x".repeat(201) }), MissionInputError);
  assert.deepEqual(validateMissionInput(mission("raport"), { temat: "  Kawa  " }), { temat: "Kawa" });
});

test("nieudana misja: zużycie wyszukiwania zostaje w liczniku (do zapisu w usage_log)", async () => {
  const { model } = mockModel([[text("to nie jest JSON")]]);
  const meter = { inputTokens: 0, outputTokens: 0 };
  const ctx: MissionContext = { research: async () => research(), model, meter };
  await assert.rejects(() => mission("raport").run({ temat: "Kawiarnie" }, ctx));
  assert.ok(meter.inputTokens >= 100, `licznik: ${JSON.stringify(meter)}`);
});

test("nieudane wyszukiwanie: zużyte już tokeny i tak trafiają do licznika misji", async () => {
  const meter = { inputTokens: 0, outputTokens: 0 };
  const failing = async (): Promise<ResearchResult> => {
    throw new ResearchError({ inputTokens: 50, outputTokens: 5 }, new Error("sieć"));
  };
  await assert.rejects(() => mission("raport").run({ temat: "Kawiarnie" }, { research: failing, meter }), ResearchError);
  assert.deepEqual(meter, { inputTokens: 50, outputTokens: 5 });
});

test("wyszukiwanie: źródło z zepsutym adresem nie przerywa misji (tytuł = adres)", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        { type: "text", text: "Notatki." },
        { type: "source", sourceType: "url", id: "s1", url: "https://[zepsuty" },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
  const result = await webResearcher(model)("Kawiarnie");
  assert.deepEqual(result.zrodla, [{ nr: 1, tytul: "https://[zepsuty", url: "https://[zepsuty" }]);
  assert.equal(result.usage.inputTokens, 10);
});
