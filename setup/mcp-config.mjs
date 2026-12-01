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

/**
 * Konfiguracja Codex (TOML): z pliku, który już jest, usuwamy tylko tabele serwerów z automatu
 * (np. [mcp_servers.supabase] i [mcp_servers.supabase.env]) i dopisujemy je na nowo na końcu.
 * Reszta pliku (Twoje serwery i ustawienia) zostaje bez zmian.
 */
export function mergeCodexConfig(existing, servers, names = OUR_SERVERS) {
  const ours = new Set(names);
  const kept = [];
  let skipping = false;
  for (const line of (existing ?? "").split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      const table = line.match(/^\s*\[\[?\s*mcp_servers\s*\.\s*"?([A-Za-z0-9_-]+)"?\s*[.\]]/);
      skipping = Boolean(table && ours.has(table[1]));
    }
    if (!skipping && !CODEX_HEADER.includes(line)) kept.push(line);
  }
  const rest = kept.join("\n").trim();
  return [...CODEX_HEADER, "", ...(rest ? [rest, ""] : []), servers.trimEnd(), ""].join("\n");
}
