"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses, type FileUIPart } from "ai";
import { useEffect, useRef, useState } from "react";
import type { AgentUIMessage } from "@/agent/agent";
import { MAX_MESSAGE_CHARS, SUGGESTIONS, WELCOME } from "@/agent/config";
import { errorText, fetchSummary, type Summary } from "@/lib/api-client";
import { stripHeavyParts } from "@/lib/messages";
import { PHOTO_TYPES, preparePhotos } from "@/lib/photos";
import MessageView from "./MessageView";
import SummaryCard from "./SummaryCard";

// ============================================================
// JEDNA ROZMOWA. useChat wysyła wiadomości do POST /api/chat
// (numer rozmowy + wszystkie wiadomości) i odbiera odpowiedź na żywo.
// Po kliknięciu "Zatwierdź"/"Odrzuć" przy narzędziu rozmowa wraca
// do serwera sama (sendAutomaticallyWhen). Zdjęcie dołączasz przyciskiem 📎
// (przeglądarka zmniejsza je przed wysłaniem: lib/photos.ts).
// ============================================================

type Props = {
  chatId: string;
  initialMessages: AgentUIMessage[];
  onSaved: () => void; // po odpowiedzi agenta odświeżamy listę rozmów
};

export default function Chat({ chatId, initialMessages, onSaved }: Props) {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FileUIPart[] | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [notice, setNotice] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryState, setSummaryState] = useState<"idle" | "loading" | string>("idle");
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const { messages, setMessages, sendMessage, status, error, stop, clearError, addToolApprovalResponse } =
    useChat<AgentUIMessage>({
      id: chatId,
      messages: initialMessages,
      transport: new DefaultChatTransport({
        api: "/api/chat",
        // Zdjęcia idą tylko z ostatniej wiadomości użytkownika, a wygenerowane obrazy bez danych:
        // inaczej po kilku zdjęciach rozmowa przekroczyłaby 4,5 MB, a tyle najwyżej przyjmuje Vercel.
        prepareSendMessagesRequest: ({ id, messages: all, body, trigger, messageId }) => ({
          body: { ...body, id, messages: stripHeavyParts(all, true), trigger, messageId },
        }),
      }),
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
      onFinish: () => onSaved(),
      onError: () => restoreRejectedMessage(),
    });
  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  /**
   * Serwer nie przyjął wiadomości (filtr wejścia, limit, za duże zdjęcia, brak sieci): wiadomość
   * znika z rozmowy i wraca do pola tekstowego. Gdyby została, serwer odrzucałby każdą następną,
   * bo za każdym razem dostaje całą rozmowę. Błąd w trakcie odpowiedzi agenta niczego nie usuwa.
   * setMessages z funkcją dostaje aktualną rozmowę od razu, także gdy błąd przyszedł, zanim
   * ekran zdążył się odświeżyć (np. brak internetu).
   */
  function restoreRejectedMessage() {
    const removed: { message?: AgentUIMessage } = {};
    setMessages((current) => {
      const last = current.at(-1);
      if (!last || last.role !== "user") return current;
      removed.message = last;
      return current.slice(0, -1);
    });
    if (!removed.message) return;
    const { parts } = removed.message;
    const text = parts.map((part) => (part.type === "text" ? part.text : "")).join("");
    const photos = parts.filter((part): part is FileUIPart => part.type === "file");
    setInput((typed) => typed || text);
    if (photos.length) setFiles((picked) => picked ?? photos);
  }

  async function pickFiles(list: FileList | null) {
    setNotice("");
    if (!list || list.length === 0) return;
    setPreparing(true);
    const prepared = await preparePhotos(list);
    setPreparing(false);
    if (fileRef.current) fileRef.current.value = ""; // ten sam plik można wybrać jeszcze raz
    if (prepared.ok) setFiles(prepared.files);
    else {
      setFiles(null);
      setNotice(prepared.error);
    }
  }

  function send(text: string) {
    const trimmed = text.trim();
    if ((!trimmed && !files) || busy || preparing) return;
    clearError();
    setNotice("");
    setSummary(null);
    void sendMessage(files ? { text: trimmed, files } : { text: trimmed });
    setInput("");
    setFiles(null);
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
          accept={PHOTO_TYPES.join(",")}
          hidden
          multiple
          onChange={(event) => void pickFiles(event.target.files)}
        />
        <button
          type="button"
          className="ghost attach"
          onClick={() => fileRef.current?.click()}
          disabled={preparing}
          aria-label="Dołącz zdjęcie"
          title="Dołącz zdjęcie"
        >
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
          placeholder={preparing ? "Przygotowuję zdjęcie…" : files ? "Zapytaj o zdjęcie…" : "Napisz wiadomość…"}
          maxLength={MAX_MESSAGE_CHARS}
          rows={2}
          aria-label="Wiadomość"
        />
        {busy ? (
          <button type="button" className="ghost" onClick={() => void stop()}>
            Zatrzymaj
          </button>
        ) : (
          <button type="submit" className="primary" disabled={preparing || (!input.trim() && !files)}>
            Wyślij
          </button>
        )}
      </form>
    </section>
  );
}
