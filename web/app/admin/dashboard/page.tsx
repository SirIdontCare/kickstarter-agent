import { pageUser } from "@/lib/page-auth";
import AdminOnly from "../../components/AdminOnly";
import AppShell from "../../components/AppShell";
import DashboardView from "../../components/DashboardView";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <AdminOnly isAdmin={user.isAdmin}>
        <DashboardView />
      </AdminOnly>
    </AppShell>
  );
}
