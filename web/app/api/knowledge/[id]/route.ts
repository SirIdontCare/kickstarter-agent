import { requireAdmin } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { deleteDocument } from "@/lib/knowledge";

// DELETE /api/knowledge/{id}: usuwa dokument z bazy wiedzy razem z fragmentami (tylko administrator).

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { response } = await requireAdmin();
  if (response) return response;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return jsonError(400, "Nieprawidłowy numer dokumentu.");
  try {
    await deleteDocument(id);
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się usunąć dokumentu.");
  }
}
