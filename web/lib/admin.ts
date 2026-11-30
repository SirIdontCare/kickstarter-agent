// ============================================================
// ADMINISTRATOR = zalogowana osoba, której e-mail jest w zmiennej ADMIN_EMAILS
// (adresy po przecinku). Sprawdzamy to zawsze na serwerze.
// ============================================================

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && adminEmails().includes(email!.trim().toLowerCase());
}
