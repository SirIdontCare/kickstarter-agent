import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import MissionsView from "../components/MissionsView";

export const metadata = { title: "Misje" };

export default async function MissionsPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <MissionsView />
    </AppShell>
  );
}
