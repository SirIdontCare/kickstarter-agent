import assert from "node:assert/strict";
import { test } from "node:test";
import { Chat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  simulateReadableStream,
  type UIMessage,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAgent } from "@/agent/agent";
import { agentChatResponse } from "@/lib/chat-response";
import { parseChatRequest } from "@/lib/http";
import { testDeps } from "./helpers";

// Pełny przepływ czatu bez serwera i bez Supabase:
// prawdziwy klient czatu AI SDK (ten sam co useChat) → ta sama logika co POST /api/chat
// (sprawdzenie zapytania + agentChatResponse) → udawany model.

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** Udawany model strumieniowy: "Zapisz: ..." → narzędzie zapisz_notatke, po wyniku narzędzia → "Zapisane.". */
function scriptedStreamModel() {
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const last = prompt[prompt.length - 1];
      const lastUser = [...prompt].reverse().find((message) => message.role === "user");
      const userText =
        lastUser && Array.isArray(lastUser.content)
          ? lastUser.content.map((part) => (part.type === "text" ? part.text : "")).join("")
          : "";
      const toolAnswered = last.role === "tool";
      const chunks: unknown[] =
        !toolAnswered && userText.toLowerCase().startsWith("zapisz")
          ? [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "zapisz_notatke",
                input: JSON.stringify({ tresc: userText.split(":")[1].trim() }),
              },
              { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
            ]
          : [
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: toolAnswered ? "Zapisane." : `Odpowiedź na: ${userText}` },
              { type: "text-end", id: "t1" },
              { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
            ];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

async function waitUntilReady(chat: Chat<UIMessage>) {
  for (let i = 0; i < 200 && chat.status !== "ready" && chat.status !== "error"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("czat: prośba o zatwierdzenie, zatwierdzenie, zapis i zapis rozmowy", async () => {
  const { deps, notes } = testDeps();
  const saved: UIMessage[][] = [];
  const usageLog: { inputTokens: number; outputTokens: number }[] = [];
  const agent = createAgent(deps, { model: scriptedStreamModel() });

  // fetch "serwera": ta sama ścieżka co app/api/chat/route.ts, bez logowania i bazy.
  const fakeFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
    const parsed = parseChatRequest(JSON.parse(String(init?.body)));
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    return agentChatResponse(agent, parsed.value.messages, {
      onSaved: async (messages) => void saved.push(messages),
      onUsage: async (entry) => void usageLog.push(entry),
    });
  };

  const chat = new Chat<UIMessage>({
    id: crypto.randomUUID(),
    transport: new DefaultChatTransport({ api: "/api/chat", fetch: fakeFetch as typeof fetch }),
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });

  // 1. Zwykła wiadomość.
  await chat.sendMessage({ text: "Cześć" });
  await waitUntilReady(chat);
  assert.equal(chat.error, undefined);
  const firstText = chat.messages.at(-1)!.parts.find((part) => part.type === "text");
  assert.equal(firstText && "text" in firstText ? firstText.text : "", "Odpowiedź na: Cześć");

  // 2. Prośba o zapis: agent czeka na decyzję.
  await chat.sendMessage({ text: "Zapisz: oddać książkę" });
  await waitUntilReady(chat);
  const toolPart = chat.messages.at(-1)!.parts.find((part) => part.type === "tool-zapisz_notatke");
  assert.ok(toolPart && "state" in toolPart && toolPart.state === "approval-requested");
  assert.equal(notes.all.length, 0);

  // 3. "Zatwierdź": rozmowa wraca do serwera sama, narzędzie zapisuje notatkę.
  await chat.addToolApprovalResponse({ id: toolPart.approval.id, approved: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await waitUntilReady(chat);
  assert.equal(chat.error, undefined);
  assert.deepEqual(
    notes.all.map((note) => note.content),
    ["oddać książkę"],
  );
  const finalParts = chat.messages.at(-1)!.parts;
  const finalTool = finalParts.find((part) => part.type === "tool-zapisz_notatke");
  assert.ok(finalTool && "state" in finalTool && finalTool.state === "output-available");
  assert.ok(finalParts.some((part) => part.type === "text" && part.text === "Zapisane."));

  // 4. Po każdej odpowiedzi zapisuje się cała rozmowa i zużycie.
  assert.equal(saved.length, 3);
  assert.equal(saved.at(-1)!.length, chat.messages.length);
  assert.equal(usageLog.length, 3);
  assert.ok(usageLog.every((entry) => entry.inputTokens > 0));

  // 5. Każdy zapis ma niepuste i różne numery wiadomości (czat rozpoznaje je po ponownym otwarciu).
  for (const snapshot of saved) {
    const ids = snapshot.map((message) => message.id);
    assert.ok(ids.every(Boolean), `puste id: ${JSON.stringify(ids)}`);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test("błąd modelu: użytkownik widzi komunikat po polsku, a zużycie i tak się zapisuje", async () => {
  const failing = new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("provider exploded: secret details");
    },
  });
  const agent = createAgent(testDeps().deps, { model: failing });
  const usageLog: unknown[] = [];
  const response = await agentChatResponse(
    agent,
    [{ id: "u1", role: "user", parts: [{ type: "text", text: "Cześć" }] }],
    { onSaved: async () => undefined, onUsage: async (entry) => void usageLog.push(entry) },
  );
  const body = await response.text();
  assert.match(body, /Agent nie odpowiedział/);
  assert.doesNotMatch(body, /secret details/);
  assert.equal(usageLog.length, 1);
});
