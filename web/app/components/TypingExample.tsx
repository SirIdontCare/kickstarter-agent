"use client";

import { useEffect, useState } from "react";

// ============================================================
// PRZYKŁAD NA STRONIE POWITALNEJ (lekcja 11): rozmowa z agentem, która „pisze się” na oczach
// odwiedzającego. To zwykły tekst z agent/config.ts (LANDING_EXAMPLE), bez wywoływania modelu.
// Serwer wysyła pełny tekst, więc bez JavaScriptu i przy ograniczonych animacjach
// (prefers-reduced-motion) widać od razu całość.
// ============================================================

type Props = { question: string; tool: string; answer: string };

/** Etapy animacji w milisekundach od startu. */
const START = 500;
const QUESTION_MS = 38; // na znak pytania
const TOOL_MS = 900; // narzędzie „w toku”, potem „gotowe”
const ANSWER_MS = 16; // na znak odpowiedzi

export default function TypingExample({ question, tool, answer }: Props) {
  // null = animacja jeszcze nie ruszyła (pokazujemy pełny tekst z serwera)
  const [elapsed, setElapsed] = useState<number | null>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const begin = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = now - begin;
      setElapsed(t);
      if (t < START + question.length * QUESTION_MS + 400 + TOOL_MS * 2 + answer.length * ANSWER_MS) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [question, answer]);

  const full = elapsed === null;
  const t = elapsed ?? 0;
  const qEnd = START + question.length * QUESTION_MS;
  const toolStart = qEnd + 400;
  const answerStart = toolStart + (tool ? TOOL_MS * 2 : 0);
  const typedQuestion = full ? question : question.slice(0, Math.max(0, Math.floor((t - START) / QUESTION_MS)));
  const showTool = tool && (full || t >= toolStart);
  const toolDone = full || t >= toolStart + TOOL_MS;
  const typedAnswer = full ? answer : answer.slice(0, Math.max(0, Math.floor((t - answerStart) / ANSWER_MS)));
  const typing = !full && t < answerStart + answer.length * ANSWER_MS;

  return (
    <div className={`typing-card${full ? "" : " ready"}`} aria-label={`Przykład: ${question}`}>
      <div className="typing-bar" aria-hidden>
        <i />
        <i />
        <i />
        <span>Przykład</span>
      </div>
      <div className="typing-body" aria-hidden={!full}>
        {typedQuestion && <p className="bubble user-bubble typing-q">{typedQuestion}</p>}
        {showTool && (
          <p className="tool typing-tool">
            {tool}
            <span className={toolDone ? "tool-ok" : "tool-wait"}>{toolDone ? "gotowe" : "w toku…"}</span>
          </p>
        )}
        {typedAnswer && (
          <p className="bubble typing-a">
            {typedAnswer}
            {typing && <span className="caret" aria-hidden />}
          </p>
        )}
      </div>
      {/* Czytniki ekranu dostają od razu całość, bez „pisania”. */}
      {!full && (
        <p className="sr-only">
          {question} {answer}
        </p>
      )}
    </div>
  );
}
