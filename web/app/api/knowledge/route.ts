import { EMBEDDING_MODEL_ID } from "@/agent/config";
import { isModelConfigured } from "@/agent/model";
import { isAdminEmail } from "@/lib/admin";
import { limitBlock, requireAdmin, requireUser } from "@/lib/guards";
import { jsonError } from "@/lib/http";
import { KnowledgeError, MAX_CONTENT, MAX_TITLE, importDocument, knowledgeReader, listDocuments } from "@/lib/knowledge";
import { logUsage } from "@/lib/limits";
import { isAdminDbConfigured, ADMIN_DB_MISSING } from "@/lib/supabase-admin";

// GET /api/knowledge: dokumenty w bazie wiedzy i czy można je zmieniać. Zalogowany widzi publiczne,
// administrator także wewnętrzne.
// POST /api/knowledge { title, content, publiczny? }: nowy dokument (tylko administrator, lekcja 6).
// publiczny: true (domyślnie) = widzą wszyscy zalogowani; false = tylko administrator.

export async function GET() {
  const { auth, response } = await requireUser();
  if (response) return response;
  try {
    const isAdmin = isAdminEmail(auth.email);
    return Response.json({ documents: await listDocuments(knowledgeReader(auth.db, isAdmin)), canEdit: isAdmin });
  } catch (error) {
    console.error(error);
    return jsonError(503, "Nie udało się wczytać bazy wiedzy. Czy w Supabase uruchomiono plik supabase/schema.sql?");
  }
}

export const maxDuration = 60;

export async function POST(req: Request) {
  const { auth, response } = await requireAdmin();
  if (response) return response;
  if (!isModelConfigured()) return jsonError(500, "Brak OPENROUTER_API_KEY w konfiguracji serwera.");
  if (!isAdminDbConfigured()) return jsonError(500, ADMIN_DB_MISSING);

  const body = (await req.json().catch(() => null)) as { title?: unknown; content?: unknown; publiczny?: unknown } | null;
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const content = typeof body?.content === "string" ? body.content.trim() : "";
  if (!title || title.length > MAX_TITLE) return jsonError(400, `Podaj tytuł (najwyżej ${MAX_TITLE} znaków).`);
  if (!content || content.length > MAX_CONTENT) return jsonError(400, `Wklej treść (najwyżej ${MAX_CONTENT} znaków).`);
  if (body?.publiczny !== undefined && typeof body.publiczny !== "boolean") {
    return jsonError(400, "Pole publiczny musi mieć wartość tak albo nie.");
  }
  const publiczny = body?.publiczny !== false;

  const blocked = await limitBlock(auth);
  if (blocked) return blocked;

  // Zużycie zapisujemy zawsze; gdy import się nie uda, szacujemy (ok. 4 znaki na token).
  let tokens = Math.ceil(content.length / 4);
  try {
    const imported = await importDocument(title, content, publiczny);
    tokens = imported.tokens;
    const { document } = imported;
    return Response.json({ id: document.id, title: document.title, chunkCount: document.chunkCount, publiczny: document.publiczny });
  } catch (error) {
    if (error instanceof KnowledgeError) return jsonError(502, error.message);
    console.error(error);
    return jsonError(502, "Nie udało się dodać dokumentu.");
  } finally {
    await logUsage(auth.db, { kind: "embedding", model: EMBEDDING_MODEL_ID, inputTokens: tokens, outputTokens: 0 }).catch(
      (error) => console.error(error),
    );
  }
}
