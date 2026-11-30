import { isAdminEmail } from "@/lib/admin";
import { requireUser } from "@/lib/guards";

// GET /api/me: kto jest zalogowany i czy jest administratorem (do nawigacji w interfejsie).

export async function GET() {
  const { auth, response } = await requireUser();
  if (response) return response;
  return Response.json({ email: auth.email, isAdmin: isAdminEmail(auth.email) });
}
