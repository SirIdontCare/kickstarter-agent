"use client";

import { getToolName, isToolUIPart } from "ai";
import type { AgentUIMessage } from "@/agent/agent";
import { approvalQuestion, stepLabel, toolLabel } from "@/agent/ui";
import Markdown from "./Markdown";

// ============================================================
// JEDNA WIADOMOŚĆ: tekst, zdjęcia, użycie narzędzi, kroki agenta i źródła.
// Narzędzie z zatwierdzaniem (TOOL_APPROVAL w agent/tools.ts) pokazuje pytanie
// i przyciski "Zatwierdź" / "Odrzuć". Etykiety narzędzi: agent/ui.ts.
// ============================================================

type Props = {
  message: AgentUIMessage;
  onApprove: (approvalId: string, approved: boolean) => void;
  disabled: boolean;
};

export default function MessageView({ message, onApprove, disabled }: Props) {
  const isUser = message.role === "user";
  const toolNames = message.parts.filter(isToolUIPart).map(getToolName);
  const sources = message.parts.flatMap((part) => (part.type === "source-url" ? [{ url: part.url, title: part.title || part.url }] : []));

  return (
    <div className={`message ${isUser ? "from-user" : "from-agent"}`}>
      {message.parts.map((part, index) => {
        const key = `${message.id}-${index}`;
        if (part.type === "text") {
          if (!part.text.trim()) return null;
          // Wiadomość osoby pokazujemy dosłownie; odpowiedź agenta z formatowaniem Markdown.
          return isUser ? (
            <p key={key} className="bubble">
              {part.text}
            </p>
          ) : (
            <Markdown key={key} text={part.text} />
          );
        }
        if (part.type === "file" && part.mediaType.startsWith("image/")) {
          // Zdjęcie od użytkownika (vision). W historii zapisanej w bazie zdjęć nie ma.
          return <img key={key} className="chat-image" src={part.url} alt="Zdjęcie od użytkownika" />;
        }
        if (!isToolUIPart(part)) return null;

        const name = getToolName(part);
        if (part.state === "approval-requested" && !part.approval.isAutomatic) {
          return (
            <div key={key} className="approval">
              <p className="approval-question">{approvalQuestion(name)}</p>
              <ToolInput input={part.input} />
              <div className="approval-buttons">
                <button type="button" className="primary" disabled={disabled} onClick={() => onApprove(part.approval.id, true)}>
                  Zatwierdź
                </button>
                <button type="button" className="ghost" disabled={disabled} onClick={() => onApprove(part.approval.id, false)}>
                  Odrzuć
                </button>
              </div>
            </div>
          );
        }
        const image = part.state === "output-available" ? generatedImage(part.output) : null;
        return (
          <div key={key} className="tool-block">
            <p className={`tool tool-${toolStatus(part.state)}`}>
              {toolLabel(name)}
              <span className="tool-state">{STATUS_TEXT[toolStatus(part.state)]}</span>
            </p>
            {image === "removed" && <p className="muted small">Obraz był w tej rozmowie (obrazów nie zapisujemy w historii).</p>}
            {image && image !== "removed" && <img className="chat-image" src={image} alt="Obraz wygenerowany przez agenta" />}
          </div>
        );
      })}

      {/* Lekcja 4: kroki agenta (pętla ReAct), gdy użył więcej niż jednego narzędzia. */}
      {!isUser && toolNames.length > 1 && (
        <p className="steps muted small">Kroki: {toolNames.map((name, i) => `${i + 1}. ${stepLabel(name)}`).join(" → ")}</p>
      )}

      {/* Lekcja 3: źródła z wyszukiwania w internecie. */}
      {sources.length > 0 && (
        <div className="sources">
          <p className="small muted">Źródła:</p>
          <ol>
            {sources.map((source) => (
              <li key={source.url}>
                <a href={source.url} target="_blank" rel="noreferrer noopener">
                  {source.title}
                </a>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

type Status = "running" | "waiting" | "done" | "error" | "denied";

const STATUS_TEXT: Record<Status, string> = {
  running: "w toku…",
  waiting: "czeka na decyzję",
  done: "gotowe",
  error: "błąd",
  denied: "odrzucone",
};

function toolStatus(state: string): Status {
  if (state === "output-available") return "done";
  if (state === "output-error") return "error";
  if (state === "output-denied") return "denied";
  if (state === "approval-requested") return "waiting";
  return "running";
}

/** Obraz z narzędzia generuj_obraz: adres data:, "removed" (usunięty z historii) albo null. */
function generatedImage(output: unknown): string | "removed" | null {
  if (!output || typeof output !== "object" || !("obraz" in output)) return null;
  const obraz = (output as { obraz: unknown }).obraz;
  if (typeof obraz === "string" && obraz.startsWith("data:image/")) return obraz;
  return obraz === null && !("blad" in output) ? "removed" : null;
}

/** Wartość pola czytelnie: lista par (np. fakty profilu) jako "nazwa: wartość" po przecinku. */
function readable(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => (item && typeof item === "object" ? Object.values(item).map(String).join(": ") : String(item)))
      .join(", ");
  }
  return JSON.stringify(value);
}

/** Dane, z którymi agent chce wywołać narzędzie, czytelnie: "pole: wartość". */
function ToolInput({ input }: { input: unknown }) {
  if (!input || typeof input !== "object") return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 1 && typeof entries[0][1] === "string") {
    return <blockquote className="approval-input">{entries[0][1]}</blockquote>;
  }
  return (
    <dl className="approval-input">
      {entries.map(([field, value]) => (
        <div key={field}>
          <dt>{field}</dt>
          <dd>{readable(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
