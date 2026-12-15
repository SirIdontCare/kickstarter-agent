import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import PlanView from "../components/PlanView";

export const metadata = { title: "Plan" };

export default async function PlanPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <PlanView />
    </AppShell>
  );
}
