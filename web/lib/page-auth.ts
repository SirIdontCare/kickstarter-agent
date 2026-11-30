import "server-only";
import { redirect } from "next/navigation";
import { isAdminEmail } from "./admin";
import { getAuth } from "./supabase-server";

// Strony aplikacji: serwer sprawdza logowanie przed pokazaniem czegokolwiek.
// proxy.ts to tylko pierwsza bramka; dane i tak przychodzą przez /api/*, które sprawdzają same.

export async function pageUser(): Promise<{ email: string; isAdmin: boolean }> {
  const auth = await getAuth();
  if (!auth) redirect("/login");
  return { email: auth.email, isAdmin: isAdminEmail(auth.email) };
}
