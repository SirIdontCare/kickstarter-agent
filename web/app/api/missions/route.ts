import { MISSIONS } from "@/agent/missions";
import { requireUser } from "@/lib/guards";

// GET /api/missions: lista misji z polami formularza (lekcja 8). Strona /misje buduje się z tej listy.

export async function GET() {
  const { response } = await requireUser();
  if (response) return response;
  return Response.json({
    missions: MISSIONS.map(({ id, nazwa, opis, pola }) => ({ id, nazwa, opis, pola })),
  });
}
