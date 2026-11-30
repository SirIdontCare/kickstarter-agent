"""ADMINISTRATOR = zalogowana osoba, której e-mail jest w zmiennej ADMIN_EMAILS (adresy po przecinku).

Sprawdzamy to zawsze na serwerze. Odpowiednik web/lib/admin.ts.
"""

import os


def admin_emails() -> list[str]:
    return [email.strip().lower() for email in os.getenv("ADMIN_EMAILS", "").split(",") if email.strip()]


def is_admin_email(email: str | None) -> bool:
    return bool(email) and email.strip().lower() in admin_emails()
