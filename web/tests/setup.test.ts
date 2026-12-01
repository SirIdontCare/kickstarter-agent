import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEX_HEADER, mergeCodexConfig, mergeJsonConfig } from "../../setup/mcp-config.mjs";

// Automat integracji (setup/integracje.mjs) nie kasuje serwerów MCP dopisanych przez kursanta.

test("JSON: serwery automatu podmienione, własne serwery i ustawienia zostają", () => {
  const existing = {
    mcpServers: { supabase: { type: "http", url: "stary" }, moj: { command: "moj-serwer" } },
    inneUstawienie: true,
  };
  const merged = mergeJsonConfig(existing, { mcpServers: { supabase: { type: "http", url: "nowy" } } });
  assert.deepEqual(merged, {
    mcpServers: { supabase: { type: "http", url: "nowy" }, moj: { command: "moj-serwer" } },
    inneUstawienie: true,
  });
  assert.deepEqual(mergeJsonConfig(null, { mcpServers: { a: 1 } }), { mcpServers: { a: 1 } });
  assert.deepEqual(mergeJsonConfig([1, 2], { mcpServers: { a: 1 } }), { mcpServers: { a: 1 } });
});

test("TOML: tabele automatu zastąpione, własne serwery i ustawienia zostają, nagłówek raz", () => {
  const servers = '[mcp_servers.supabase]\nurl = "nowy"\n';
  const existing = [
    ...CODEX_HEADER,
    "",
    'model = "gpt-6"',
    "",
    "[mcp_servers.supabase]",
    'url = "stary"',
    "",
    "[mcp_servers.supabase.env]",
    'KLUCZ = "x"',
    "",
    "[mcp_servers.moj]",
    'command = "moj-serwer"',
    "",
  ].join("\r\n");
  const merged = mergeCodexConfig(existing, servers);
  assert.equal(merged.split(CODEX_HEADER[0]).length, 2, "nagłówek powtórzony");
  assert.match(merged, /model = "gpt-6"/);
  assert.match(merged, /\[mcp_servers\.moj\]\ncommand = "moj-serwer"/);
  assert.doesNotMatch(merged, /stary|KLUCZ/);
  assert.match(merged, /url = "nowy"/);
  assert.equal(mergeCodexConfig(merged, servers), merged, "drugie uruchomienie nic nie zmienia");
  assert.equal(mergeCodexConfig("", servers), [...CODEX_HEADER, "", servers.trimEnd(), ""].join("\n"));
});
