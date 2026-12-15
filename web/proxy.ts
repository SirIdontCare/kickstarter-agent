import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { pythonUrl } from "@/lib/python-url";

// ============================================================
// PROXY: kod, który działa przed każdą stroną i każdym endpointem.
// 1. Odświeża sesję Supabase (ciasteczka), żeby logowanie nie wygasało w trakcie pracy.
// 2. Strony aplikacji tylko dla zalogowanych; landing (/) i logowanie dla wszystkich.
//    Zalogowana osoba na / albo /login trafia od razu do czatu.
// 3. WERSJA PYTHON: gdy ustawiona jest zmienna AGENT_API_URL, każde /api/* trafia do backendu
//    w Pythonie. Zapytania osób dostają token sesji (Authorization: Bearer), a zapytania automatów
//    (/api/cron/*, /api/webhook) zachowują własny nagłówek z sekretem.
//
// To tylko pierwsza bramka. Każda strona i każdy endpoint i tak sprawdza użytkownika sam.
// ============================================================

/** Adres backendu w Pythonie, np. http://localhost:8000. Pusty = agent w TypeScript (web/agent). */
const AGENT_API_URL = process.env.AGENT_API_URL?.trim().replace(/\/+$/, "") || "";

/** Strony dostępne bez logowania. */
const PUBLIC_PAGES = ["/", "/login", "/opengraph-image", "/icon", "/apple-icon", "/manifest.webmanifest"];

/** Endpointy automatów: chroni je sekret albo podpis w nagłówku, nie sesja. */
const MACHINE_APIS = ["/api/cron/", "/api/webhook", "/api/billing/webhook"];

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const isMachine = MACHINE_APIS.some((prefix) => pathname.startsWith(prefix));
  let response = NextResponse.next({ request });
  let signedIn = false;
  let accessToken: string | null = null;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (url && key && !isMachine) {
    const supabase = createServerClient(url, key, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        // Odświeżoną sesję zapisujemy w zapytaniu (dla strony) i w odpowiedzi (dla przeglądarki).
        setAll: (cookiesToSet, headers) => {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
          for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
        },
      },
    });
    // getClaims() sprawdza podpis sesji i w razie potrzeby ją odświeża.
    const { data } = await supabase.auth.getClaims();
    signedIn = Boolean(data?.claims?.sub);
    if (signedIn && isApi && AGENT_API_URL) {
      // Token sesji (już sprawdzonej wyżej) przekazujemy backendowi w Pythonie.
      const { data: sessionData } = await supabase.auth.getSession();
      accessToken = sessionData.session?.access_token ?? null;
    }
  }

  if (isApi) {
    if (!AGENT_API_URL) return response; // wersja web: endpointy z app/api/
    return forwardToPython(`${pathname}${search}`, request, isMachine ? undefined : accessToken, response);
  }
  if (pathname.startsWith("/auth/")) return response; // powrót z logowania przez Google

  const isPublic = PUBLIC_PAGES.includes(pathname);
  // Zalogowany na landingu albo logowaniu → czat. Niezalogowany na stronie aplikacji → logowanie.
  if (signedIn && (pathname === "/" || pathname === "/login")) return redirectTo(request, "/chat", response);
  if (!signedIn && !isPublic) return redirectTo(request, "/login", response);
  return response;
}

function redirectTo(request: NextRequest, path: string, session: NextResponse) {
  const target = request.nextUrl.clone();
  target.pathname = path;
  target.search = "";
  return withCookies(NextResponse.redirect(target), session);
}

/**
 * Przekazuje zapytanie do backendu w Pythonie. Adres docelowy to zawsze AGENT_API_URL
 * (z tą samą ścieżką), więc token nie może trafić pod inny adres.
 * Ciasteczek nie wysyłamy dalej. accessToken: string = token osoby; null = brak sesji;
 * undefined = endpoint automatu, nagłówek Authorization (sekret) zostaje bez zmian.
 */
function forwardToPython(path: string, request: NextRequest, accessToken: string | null | undefined, session: NextResponse) {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  if (accessToken !== undefined) {
    headers.delete("authorization");
    if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  }
  return withCookies(NextResponse.rewrite(pythonUrl(AGENT_API_URL, path), { request: { headers } }), session);
}

/**
 * Przenosi odświeżone ciasteczka sesji do odpowiedzi, razem z nagłówkami,
 * które zakazują zapisywania tej odpowiedzi w pamięci podręcznej (Cache-Control itp.).
 */
function withCookies(target: NextResponse, source: NextResponse) {
  for (const cookie of source.cookies.getAll()) target.cookies.set(cookie);
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = source.headers.get(name);
    if (value) target.headers.set(name, value);
  }
  return target;
}

export const config = {
  // Proxy pomija pliki statyczne i obrazki.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
