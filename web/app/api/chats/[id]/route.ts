import { deleteChat, getChat, isChatId } from "@/lib/chats";
import { requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";

// GET /api/chats/{id}: jedna rozmowa z wiadomościami.
// DELETE /api/chats/{id}: usunięcie rozmowy.

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { auth, response } = await requireUser();
  if (response) return response;
  const { id } = await params;
  if (!isChatId(id)) return jsonError(400, "Nieprawidłowy numer rozmowy.");
  try {
    const chat = await getChat(auth.db, id);
    return chat ? Response.json(chat) : jsonError(404, "Nie ma takiej rozmowy.");
  } catch (error) {
    console.error("Nie udało się wczytać rozmowy:", error);
    return jsonError(503, "Nie udało się wczytać rozmowy.");
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const { auth, response } = await requireUser();
  if (response) return response;
  const { id } = await params;
  if (!isChatId(id)) return jsonError(400, "Nieprawidłowy numer rozmowy.");
  try {
    await deleteChat(auth.db, id);
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("Nie udało się usunąć rozmowy:", error);
    return jsonError(503, "Nie udało się usunąć rozmowy.");
  }
}
