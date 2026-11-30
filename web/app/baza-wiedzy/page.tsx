import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import KnowledgeView from "../components/KnowledgeView";

export const metadata = { title: "Baza wiedzy" };

export default async function KnowledgePage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <KnowledgeView />
    </AppShell>
  );
}
