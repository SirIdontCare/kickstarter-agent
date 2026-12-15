"use client";

import { useCallback, useEffect, useState } from "react";
import type { AgentUIMessage } from "@/agent/agent";
import { errorText, fetchChat, fetchChats, removeChat, type ChatListItem } from "@/lib/api-client";
import Chat from "./Chat";

// ============================================================
// CZAT: lista rozmów po lewej, rozmowa po prawej.
// Nowa rozmowa dostaje numer (uuid) w przeglądarce; w bazie pojawia się
// po pierwszej odpowiedzi agenta.
// ============================================================

type Active = { id: string; messages: AgentUIMessage[] };

const newChat = (): Active => ({ id: crypto.randomUUID(), messages: [] });

export default function ChatApp() {
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [active, setActive] = useState<Active | null>(null);
  const [notice, setNotice] = useState("");
  const [listOpen, setListOpen] = useState(false);

  const refreshChats = useCallback(async () => {
    try {
      setChats(await fetchChats());
    } catch (error) {
      setNotice(errorText(error));
    }
  }, []);

  useEffect(() => {
    setActive(newChat());
    void refreshChats();
  }, [refreshChats]);

  async function openChat(id: string) {
    setNotice("");
    try {
      const chat = await fetchChat(id);
      setActive({ id: chat.id, messages: chat.messages as AgentUIMessage[] });
    } catch (error) {
      setNotice(errorText(error));
    }
  }

  async function deleteChat(id: string) {
    if (!window.confirm("Usunąć tę rozmowę? Tego nie da się cofnąć.")) return;
    try {
      await removeChat(id);
      if (active?.id === id) setActive(newChat());
      await refreshChats();
    } catch (error) {
      setNotice(errorText(error));
    }
  }

  return (
    <div className="chat-layout">
      <aside className={`sidebar${listOpen ? " open" : ""}`}>
        <div className="sidebar-top">
          <button
            type="button"
            className="primary"
            onClick={() => {
              setActive(newChat());
              setListOpen(false);
            }}
          >
            + Nowa rozmowa
          </button>
          {/* Na telefonie lista rozmów jest zwinięta, żeby czat zaczynał się u góry ekranu. */}
          <button
            type="button"
            className="ghost list-toggle"
            aria-expanded={listOpen}
            aria-controls="chat-list"
            onClick={() => setListOpen((open) => !open)}
          >
            Rozmowy ({chats.length}) {listOpen ? "▴" : "▾"}
          </button>
        </div>
        <nav className="chat-list" id="chat-list" aria-label="Rozmowy">
          {chats.length === 0 && <p className="muted small">Tu pojawią się Twoje rozmowy.</p>}
          {chats.map((chat) => (
            <div key={chat.id} className={`chat-item${chat.id === active?.id ? " active" : ""}`}>
              <button
                type="button"
                className="chat-open"
                onClick={() => {
                  setListOpen(false);
                  void openChat(chat.id);
                }}
                title={chat.title}
              >
                {chat.title}
              </button>
              <button type="button" className="chat-delete" onClick={() => deleteChat(chat.id)} aria-label="Usuń rozmowę">
                ×
              </button>
            </div>
          ))}
        </nav>
      </aside>

      <main className="main">
        {notice && (
          <p className="notice" role="alert">
            {notice}
          </p>
        )}
        {active && <Chat key={active.id} chatId={active.id} initialMessages={active.messages} onSaved={refreshChats} />}
      </main>
    </div>
  );
}
