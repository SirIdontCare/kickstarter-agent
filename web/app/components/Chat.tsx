"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";
import { useEffect, useRef, useState } from "react";
import type { AgentUIMessage } from "@/agent/agent";
import { MAX_MESSAGE_CHARS, SUGGESTIONS, WELCOME } from "@/agent/config";
import { errorText, fetchSummary, type Summary } from "@/lib/api-client";
import MessageView from "./MessageView";
import SummaryCard from "./SummaryCard";

// ============================================================
// JEDNA ROZMOWA. useChat wysyła wiadomości do POST /api/chat
// (numer rozmowy + wszystkie wiadomości) i odbiera odpowiedź na żywo.
// Po kliknięciu "Zatwierdź"/"Odrzuć" przy narzędziu rozmowa wraca
// do serwera sama (sendAutomaticallyWhen). Zdjęcie dołączasz przyciskiem 📎.
// ============================================================

type Props = {
  chatId: string;
  initialMessages: AgentUIMessage[];
  onSaved: () => void; // po odpowiedzi agenta odświeżamy listę rozmów
};

const IMAGE_TYPES = "image/jpeg,image/png,image/webp";
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export default function Chat({ chatId, initialMessages, onSaved }: Props) {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FileList | null>(null);
  const [notice, setNotice] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryState, setSummaryState] = useState<"idle" | "loading" | string>("idle");
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const { messages, sendMessage, status, error, stop, clearError, addToolApprovalResponse } = useChat<AgentUIMessage>({
    id: chatId,
    messages: initialMessages,
    transport: new DefaultChatTransport({ api: "/api/chat" }),
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: () => onSaved(),
  });

  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  function pickFiles(list: FileList | null) {
    setNotice("");
    if (list && [...list].some((file) => file.size > MAX_IMAGE_BYTES)) {
      setNotice("Zdjęcie jest za duże (najwyżej 3 MB).");
      return;
    }
    setFiles(list && list.length ? list : null);
  }

  function send(text: string) {
    const trimmed = text.trim();
    if ((!trimmed && !files) || busy) return;
    clearError();
    setSummary(null);
    void sendMessage(files ? { text: trimmed, files } : { text: trimmed });
    setInput("");
    setFiles(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function summarize() {
    setSummaryState("loading");
    try {
      setSummary(await fetchSummary(chatId));
      setSummaryState("idle");
    } catch (err) {
      setSummaryState(errorText(err));
    }
  }

  return (
    <section className="chat">
      <header className="chat-header">
        <span className="muted small">{messages.length ? `${messages.length} wiadomości` : "Nowa rozmowa"}</span>
        <button type="button" className="ghost" onClick={summarize} disabled={busy || messages.length < 2 || summaryState === "loading"}>
          {summaryState === "loading" ? "Podsumowuję…" : "Podsumuj rozmowę"}
        </button>
      </header>

      {summary && <SummaryCard summary={summary} onClose={() => setSummary(null)} />}
      {summaryState !== "idle" && summaryState !== "loading" && <p className="notice">{summaryState}</p>}

      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <p>{WELCOME}</p>
            <div className="suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button key={suggestion} type="button" className="chip" onClick={() => send(suggestion)}>
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            onApprove={(id, approved) => addToolApprovalResponse({ id, approved })}
            disabled={busy}
          />
        ))}
        {status === "submitted" && <p className="muted small thinking">Agent myśli…</p>}
        {(error || notice) && (
          <p className="notice" role="alert">
            {error ? errorText(error) : notice}
          </p>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          send(input);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_TYPES}
          hidden
          multiple
          onChange={(event) => pickFiles(event.target.files)}
        />
        <button type="button" className="ghost attach" onClick={() => fileRef.current?.click()} aria-label="Dołącz zdjęcie" title="Dołącz zdjęcie">
          📎{files ? ` ${files.length}` : ""}
        </button>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            // Enter wysyła, Shift+Enter robi nową linię.
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send(input);
            }
          }}
          placeholder={files ? "Zapytaj o zdjęcie…" : "Napisz wiadomość…"}
          maxLength={MAX_MESSAGE_CHARS}
          rows={2}
          aria-label="Wiadomość"
        />
        {busy ? (
          <button type="button" className="ghost" onClick={() => void stop()}>
            Zatrzymaj
          </button>
        ) : (
          <button type="submit" className="primary" disabled={!input.trim() && !files}>
            Wyślij
          </button>
        )}
      </form>
    </section>
  );
}
