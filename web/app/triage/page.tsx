import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import TriageView from "../components/TriageView";

export const metadata = { title: "Triage" };

export default async function TriagePage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <TriageView />
    </AppShell>
  );
}
