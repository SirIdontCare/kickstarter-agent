import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { createAgent } from "@/agent/agent";
import { MAX_WEB_SEARCHES_PER_REPLY } from "@/agent/config";
import { webSearchTool } from "@/agent/model";
import { searchBudgetSpent, searchesUsed } from "@/agent/search-budget";
import { supabaseKnowledge } from "@/lib/knowledge-search";
import { testDeps, text, toolCall, usage } from "./helpers";

// Limit wyszukań w internecie na jedną odpowiedź i baza wiedzy z dokumentami wewnętrznymi.

const searched = (count: number) => ({ usage: { raw: { server_tool_use_details: { web_search_requests: count } } } });

test("licznik wyszukań: liczba podana przez OpenRouter, a bez niej jedno wyszukanie na krok ze źródłami", () => {
  assert.equal(searchesUsed([searched(2), searched(1)]), 3);
  assert.equal(searchesUsed([{ usage: {}, sources: [{ sourceType: "url" }] }]), 1);
  assert.equal(searchesUsed([{ usage: {}, sources: [] }, { usage: { raw: { prompt_tokens: 5 } } }]), 0);
  assert.equal(searchBudgetSpent([searched(MAX_WEB_SEARCHES_PER_REPLY - 1)]), false);
  assert.equal(searchBudgetSpent([searched(MAX_WEB_SEARCHES_PER_REPLY)]), true);
});

test("narzędzie wyszukiwania przekazuje OpenRouter limit max_uses", () => {
  const tool = webSearchTool(2) as unknown as { args: { parameters: { max_uses: number; max_results: number } } };
  assert.equal(tool.args.parameters.max_uses, 2);
  assert.equal(tool.args.parameters.max_results, 5);
});

test("po wyczerpaniu limitu wyszukań agent pracuje dalej, ale bez wyszukiwarki", async () => {
  const { deps } = testDeps();
  const offered: string[][] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ tools }) => {
      offered.push((tools ?? []).map((tool) => tool.name));
      // Krok 1: model wyszukał tyle razy, ile wynosi limit, i zawołał zwykłe narzędzie. Krok 2: odpowiedź.
      if (offered.length === 1) {
        return {
          content: [toolCall("czas", {})],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage: { ...usage, raw: { server_tool_use_details: { web_search_requests: MAX_WEB_SEARCHES_PER_REPLY } } },
          warnings: [],
        };
      }
      return { content: [text("Gotowe.")], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    },
  });
  const result = await createAgent({ ...deps, webSearch: true }, { model }).generate({ prompt: "Poszukaj i powiedz, która godzina" });
  assert.equal(result.text, "Gotowe.");
  assert.ok(offered[0].includes("wyszukiwanie"), "w pierwszym kroku wyszukiwarka jest dostępna");
  assert.ok(!offered[1].includes("wyszukiwanie"), "po limicie wyszukiwarki już nie ma");
  assert.ok(offered[1].includes("czas"), "pozostałe narzędzia zostają");
});

test("baza wiedzy: zużycie zapisuje klient osoby, a szuka klient podany osobno (administrator)", async () => {
  const usageRows: unknown[] = [];
  const asked: string[] = [];
  const userDb = {
    from: () => ({ insert: async (row: unknown) => (usageRows.push(row), { error: null }) }),
    rpc: async () => (asked.push("osoba"), { data: [], error: null }),
  } as unknown as SupabaseClient;
  const adminDb = {
    rpc: async () => (asked.push("administrator"), { data: [{ title: "Marże", content: "30%", similarity: 0.8 }], error: null }),
  } as unknown as SupabaseClient;
  const model = new MockEmbeddingModelV4({ doEmbed: { embeddings: [[0.1]], usage: { tokens: 3 }, warnings: [] } });

  const found = await supabaseKnowledge(userDb, model, adminDb).search("Jaka marża?");
  assert.deepEqual(found, [{ tytul: "Marże", tresc: "30%", podobienstwo: 0.8 }]);
  assert.deepEqual(asked, ["administrator"]);
  assert.equal(usageRows.length, 1); // zużycie liczy się do limitów osoby, nie znika bez user_id

  await supabaseKnowledge(userDb, model).search("Jaka marża?");
  assert.deepEqual(asked, ["administrator", "osoba"]); // domyślnie szuka sama osoba (tylko publiczne)
});

test("zapytanie do OpenRouter niesie max_uses w parametrach narzędzia openrouter:web_search", async () => {
  const { generateText } = await import("ai");
  const { chatModel } = await import("@/agent/model");
  const bodies: { tools?: unknown[] }[] = [];
  const realFetch = globalThis.fetch;
  const hadKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY ??= "test";
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));
    const reply = {
      id: "gen-1",
      model: "test",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    return new Response(JSON.stringify(reply), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await generateText({ model: chatModel(), prompt: "hej", tools: { wyszukiwanie: webSearchTool() } });
  } finally {
    globalThis.fetch = realFetch;
    if (hadKey === undefined) delete process.env.OPENROUTER_API_KEY;
  }
  const tool = bodies[0].tools?.find((entry) => (entry as { type?: string }).type === "openrouter:web_search") as
    | { parameters?: { max_uses?: number } }
    | undefined;
  assert.equal(tool?.parameters?.max_uses, MAX_WEB_SEARCHES_PER_REPLY);
});
