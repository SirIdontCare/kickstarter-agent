// ============================================================
// SCALANIE KONFIGURACJI MCP (używa go setup/integracje.mjs).
// Automat zmienia tylko swoje serwery: serwery i ustawienia, które dopisałeś sam,
// zostają w plikach .mcp.json, .agents/mcp_config.json i .codex/config.toml.
// Test: web/tests/setup.test.ts.
// ============================================================

/** Serwery, które zapisuje automat. Inne serwery w plikach konfiguracji są Twoje i zostają. */
export const OUR_SERVERS = ["supabase", "vercel", "github", "context7", "playwright"];

/** Pierwsze linie pliku .codex/config.toml. */
export const CODEX_HEADER = [
  "# Serwery MCP dla Codex w tym projekcie (plik generuje setup/integracje.mjs).",
  "# Codex czyta ten plik, gdy uznasz projekt za zaufany (trusted).",
];

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Konfiguracja JSON (Claude Code, Antigravity): serwery z automatu zastępują tylko swoje wpisy
 * w mcpServers, a serwery dopisane przez Ciebie i inne ustawienia pliku zostają.
 */
export function mergeJsonConfig(existing, generated) {
  const base = isObject(existing) ? existing : {};
  const servers = isObject(base.mcpServers) ? base.mcpServers : {};
  return { ...base, mcpServers: { ...servers, ...generated.mcpServers } };
}

/** Nazwa bez cudzysłowów i spacji: `mcp_servers . "supabase"` → `mcp_servers.supabase`. */
function plainName(name) {
  return name.replace(/["']/g, "").replace(/\s*\.\s*/g, ".").trim();
}

/** Ile nawiasów [ i { zostaje otwartych w linii (bez tekstu w cudzysłowach): wartość na kilka linii. */
function openBrackets(line) {
  const code = line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").replace(/#.*$/, "");
  return (code.match(/[[{]/g) ?? []).length - (code.match(/[\]}]/g) ?? []).length;
}

/**
 * Konfiguracja Codex (TOML): z pliku, który już jest, usuwamy tylko serwery z automatu i dopisujemy
 * je na nowo na końcu. Usuwamy każdy zapis takiego serwera: tabele ([mcp_servers.supabase],
 * [mcp_servers.supabase.env]), tabelę w jednej linii pod [mcp_servers] (supabase = { ... }) i klucze
 * z kropkami (mcp_servers.supabase.url = ...); inaczej TOML miałby ten sam klucz dwa razy.
 * Reszta pliku (Twoje serwery i ustawienia) zostaje bez zmian.
 */
export function mergeCodexConfig(existing, servers, names = OUR_SERVERS) {
  const ours = new Set(names);
  const isOurs = (path) => {
    const server = path.match(/^mcp_servers\.([A-Za-z0-9_-]+)(?:\.|$)/);
    return Boolean(server && ours.has(server[1]));
  };
  const kept = [];
  let table = ""; // bieżąca tabela ("" = początek pliku)
  let skippingTable = false; // cała tabela jednego z naszych serwerów
  let open = 0; // otwarte nawiasy wartości na kilka linii (np. args = [ ... ])
  let skippingValue = false;
  for (const line of (existing ?? "").split(/\r?\n/)) {
    if (open > 0) {
      open += openBrackets(line);
      if (!skippingValue && !skippingTable) kept.push(line);
      continue;
    }
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/);
    if (header) {
      table = plainName(header[1]);
      skippingTable = isOurs(table);
      if (!skippingTable) kept.push(line);
      continue;
    }
    const key = line.match(/^\s*([A-Za-z0-9_\-."' ]+?)\s*=/);
    const path = key ? plainName(table ? `${table}.${key[1]}` : key[1]) : "";
    skippingValue = skippingTable || (Boolean(key) && isOurs(path));
    open = key ? Math.max(0, openBrackets(line)) : 0;
    if (!skippingValue && !CODEX_HEADER.includes(line)) kept.push(line);
  }
  const rest = kept.join("\n").trim();
  return [...CODEX_HEADER, "", ...(rest ? [rest, ""] : []), servers.trimEnd(), ""].join("\n");
}
