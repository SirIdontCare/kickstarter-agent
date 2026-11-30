import { pageUser } from "@/lib/page-auth";
import AppShell from "../components/AppShell";
import ProfileView from "../components/ProfileView";

export const metadata = { title: "Profil" };

export default async function ProfilePage() {
  const user = await pageUser();
  return (
    <AppShell {...user}>
      <ProfileView />
    </AppShell>
  );
}
