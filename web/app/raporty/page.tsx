import { pageUser } from "@/lib/page-auth";
import AdminOnly from "../components/AdminOnly";
import AppShell from "../components/AppShell";
import BriefingsView from "../components/BriefingsView";

export const metadata = { title: "Raporty" };

export default async function BriefingsPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <AdminOnly isAdmin={user.isAdmin}>
        <BriefingsView />
      </AdminOnly>
    </AppShell>
  );
}
