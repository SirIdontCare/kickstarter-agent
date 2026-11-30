import { pageUser } from "@/lib/page-auth";
import AdminOnly from "../../components/AdminOnly";
import AppShell from "../../components/AppShell";
import SecurityView from "../../components/SecurityView";

export const metadata = { title: "Bezpieczeństwo" };

export default async function SecurityPage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <AdminOnly isAdmin={user.isAdmin}>
        <SecurityView />
      </AdminOnly>
    </AppShell>
  );
}
