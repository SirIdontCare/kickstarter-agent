import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import ChatApp from "../components/ChatApp";

// Czat z agentem. Rozmowy i wiadomości przychodzą przez /api/*, więc strona działa
// tak samo z agentem w TypeScript (web/agent) i z backendem w Pythonie.

export const metadata = { title: "Czat" };

export default async function ChatPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <ChatApp />
    </AppShell>
  );
}
