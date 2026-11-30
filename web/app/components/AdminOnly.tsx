// Treść tylko dla administratora (ADMIN_EMAILS sprawdzane na serwerze w page-auth).
// To tylko widok: dane strony i tak przychodzą z /api/*, które sprawdza uprawnienia samo.

export default function AdminOnly({ isAdmin, children }: { isAdmin: boolean; children: React.ReactNode }) {
  if (isAdmin) return <>{children}</>;
  return (
    <div className="page">
      <h1>Brak dostępu</h1>
      <p className="muted">Ta strona jest tylko dla administratora aplikacji (adres e-mail w zmiennej ADMIN_EMAILS).</p>
    </div>
  );
}
