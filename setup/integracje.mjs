#!/usr/bin/env node
// ============================================================
// AUTOMAT INTEGRACJI: jedno polecenie podpina Supabase, Vercel, GitHub, Context7 i Playwright
// do Claude Code, Codex i Google Antigravity w TYM projekcie.
//
//   node setup/integracje.mjs            konfiguracja (pyta o brakujące dane)
//   node setup/integracje.mjs --sprawdz  tylko sprawdzenie, nic nie zapisuje
//
// Co robi:
//   1. Sprawdza narzędzia: Node, git, GitHub CLI (gh), Claude Code, Codex, Antigravity.
//   2. Ustala projekt Supabase (z web/.env.local albo pyta o adres projektu).
//   3. Zapisuje konfigurację serwerów MCP dla każdego agenta (pliki projektu, bez sekretów):
//        Claude Code  → .mcp.json
//        Codex        → .codex/config.toml
//        Antigravity  → .agents/mcp_config.json
//      Plik, który już jest, automat uzupełnia: zmienia tylko swoje serwery, a serwery
//      i ustawienia dopisane przez Ciebie zostają. Poprzednia wersja zostaje obok jako plik .bak.
//   4. Sprawdza, czy skille są w miejscach, które czytają agenci (.claude/skills, .agents/skills).
//   5. Wypisuje, gdzie zalogować się w przeglądarce (OAuth) i jak podać token GitHuba.
//
// Bezpieczeństwo: w plikach nie ma kluczy. Supabase jest ograniczony do jednego projektu
// (project_ref). Token GitHuba agent bierze ze zmiennej środowiskowej GITHUB_PERSONAL_ACCESS_TOKEN.
// Każde użycie narzędzia MCP agent pokazuje do zatwierdzenia: czytaj, zanim klikniesz.
// ============================================================

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { mergeCodexConfig, mergeJsonConfig } from "./mcp-config.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_ONLY = process.argv.includes("--sprawdz");
const WINDOWS = process.platform === "win32";

const SUPABASE_FEATURES = "database,docs,development,debugging";
const PLAYWRIGHT_ARGS = ["-y", "@playwright/mcp@latest", "--isolated"];

const ok = (text) => console.log(`  ✓ ${text}`);
const warn = (text) => console.log(`  ! ${text}`);
const info = (text) => console.log(`    ${text}`);

/** Czy polecenie jest dostępne w terminalu? Zwraca pierwszą linię wersji albo null. */
function version(command, args = ["--version"]) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: WINDOWS, timeout: 15_000 });
  if (result.status !== 0) return null;
  return (result.stdout || result.stderr).trim().split("\n")[0];
}

function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || "";
}

/** Adres projektu Supabase z web/.env.local (bez wypisywania kluczy). */
function supabaseRefFromEnvFile() {
  const file = join(ROOT, "web", ".env.local");
  if (!existsSync(file)) return null;
  const match = readFileSync(file, "utf8").match(/^NEXT_PUBLIC_SUPABASE_URL\s*=\s*"?https:\/\/([a-z0-9]{10,40})\.supabase\.co/m);
  return match ? match[1] : null;
}

function refFromInput(text) {
  const trimmed = text.trim();
  const fromUrl = trimmed.match(/https?:\/\/([a-z0-9]{10,40})\.supabase\.co/);
  if (fromUrl) return fromUrl[1];
  const fromDashboard = trimmed.match(/supabase\.com\/dashboard\/project\/([a-z0-9]{10,40})/);
  if (fromDashboard) return fromDashboard[1];
  return /^[a-z0-9]{10,40}$/.test(trimmed) ? trimmed : null;
}

function supabaseUrl(ref) {
  return `https://mcp.supabase.com/mcp?project_ref=${ref}&features=${SUPABASE_FEATURES}`;
}

/** Polecenie stdio dla Playwright: na Windows przez cmd /c (pewniejsze w Codex i Antigravity). */
function playwrightCommand() {
  return WINDOWS ? { command: "cmd", args: ["/c", "npx", ...PLAYWRIGHT_ARGS] } : { command: "npx", args: PLAYWRIGHT_ARGS };
}

// ---------- pliki konfiguracji ----------

function claudeConfig(ref) {
  return {
    mcpServers: {
      supabase: { type: "http", url: supabaseUrl(ref) },
      vercel: { type: "http", url: "https://mcp.vercel.com" },
      github: {
        type: "http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: { Authorization: "Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}" },
      },
      context7: { type: "http", url: "https://mcp.context7.com/mcp" },
      playwright: { type: "stdio", ...playwrightCommand() },
    },
  };
}

/** Tabele [mcp_servers.*] dla Codex (bez nagłówka pliku). */
function codexServers(ref) {
  const pw = playwrightCommand();
  const toml = (value) => JSON.stringify(value);
  return [
    "[mcp_servers.supabase]",
    `url = ${toml(supabaseUrl(ref))}`,
    "",
    "[mcp_servers.vercel]",
    `url = "https://mcp.vercel.com"`,
    "",
    "[mcp_servers.github]",
    `url = "https://api.githubcopilot.com/mcp/"`,
    `bearer_token_env_var = "GITHUB_PERSONAL_ACCESS_TOKEN"`,
    "",
    "[mcp_servers.context7]",
    `url = "https://mcp.context7.com/mcp"`,
    "startup_timeout_sec = 30",
    "",
    "[mcp_servers.playwright]",
    `command = ${toml(pw.command)}`,
    `args = ${toml(pw.args)}`,
    "startup_timeout_sec = 60",
    "",
  ].join("\n");
}

function antigravityConfig(ref) {
  // GitHub w Antigravity: przez GitHub CLI (gh) w terminalu agenta; serwer MCP GitHuba wymagałby tokenu w pliku.
  return {
    mcpServers: {
      supabase: { serverUrl: supabaseUrl(ref) },
      vercel: { serverUrl: "https://mcp.vercel.com" },
      context7: { serverUrl: "https://mcp.context7.com/mcp" },
      playwright: playwrightCommand(),
    },
  };
}

/** Zapis pliku. Gdy plik już jest i coś się w nim zmienia, poprzednia wersja zostaje obok jako .bak. */
function write(relativePath, text) {
  const file = join(ROOT, relativePath);
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) {
    writeFileSync(file, text, "utf8");
    return ok(`zapisano ${relativePath}`);
  }
  if (readFileSync(file, "utf8") === text) return ok(`${relativePath} jest aktualny`);
  copyFileSync(file, `${file}.bak`);
  writeFileSync(file, text, "utf8");
  ok(`zaktualizowano ${relativePath} (poprzednia wersja: ${relativePath}.bak)`);
}

/** Plik JSON z serwerami MCP: uzupełniamy ten, który już jest. Uszkodzony JSON zastępujemy (kopia w .bak). */
function writeJson(relativePath, generated) {
  const file = join(ROOT, relativePath);
  let existing = null;
  if (existsSync(file)) {
    try {
      existing = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      warn(`${relativePath} nie jest poprawnym plikiem JSON: zapisuję nowy`);
    }
  }
  write(relativePath, `${JSON.stringify(mergeJsonConfig(existing, generated), null, 2)}\n`);
}

/** Plik Codex: uzupełniamy ten, który już jest (mergeCodexConfig). */
function writeCodex(relativePath, servers) {
  const file = join(ROOT, relativePath);
  write(relativePath, mergeCodexConfig(existsSync(file) ? readFileSync(file, "utf8") : "", servers));
}

// ---------- skille ----------

/** Lista plików w folderze (ścieżki względne), do porównania kopii skilla. */
function listFiles(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full, `${prefix}${name}/`) : [`${prefix}${name}`];
  });
}

function sameFolder(a, b) {
  const files = listFiles(a);
  return (
    files.length === listFiles(b).length &&
    files.every((file) => existsSync(join(b, file)) && readFileSync(join(a, file), "utf8") === readFileSync(join(b, file), "utf8"))
  );
}

/** Skille: .agents/skills (Codex, Antigravity) to wzór; Claude Code czyta kopię z .claude/skills. */
function checkSkills() {
  const shared = join(ROOT, ".agents", "skills");
  const claude = join(ROOT, ".claude", "skills");
  if (!existsSync(shared)) return warn("brak folderu .agents/skills");
  for (const name of readdirSync(shared)) {
    const source = join(shared, name);
    if (!existsSync(join(source, "SKILL.md"))) continue;
    const copy = join(claude, name);
    if (sameFolder(source, copy)) ok(`skill ${name}: Codex, Antigravity (.agents/skills) i Claude Code (.claude/skills)`);
    else if (CHECK_ONLY) warn(`skill ${name}: kopia dla Claude Code jest nieaktualna (uruchom bez --sprawdz)`);
    else {
      // Starą kopię przenosimy do .claude/skills.bak (poza folder, który czyta Claude Code):
      // nie zostają w niej pliki usunięte ze wzoru, a zmiany zrobione w kopii nie przepadają.
      if (existsSync(copy)) {
        const backup = join(ROOT, ".claude", "skills.bak", name);
        rmSync(backup, { recursive: true, force: true });
        mkdirSync(dirname(backup), { recursive: true });
        renameSync(copy, backup);
        info(`poprzednia kopia: .claude/skills.bak/${name}`);
      }
      cpSync(source, copy, { recursive: true });
      ok(`skill ${name}: skopiowano do .claude/skills dla Claude Code`);
    }
  }
}

// ---------- program ----------

async function main() {
  console.log(`\nAutomat integracji${CHECK_ONLY ? " (tylko sprawdzenie)" : ""}: ${ROOT}\n`);

  console.log("1. Narzędzia na komputerze");
  const node = Number(process.versions.node.split(".")[0]);
  node >= 22 ? ok(`Node ${process.versions.node}`) : warn(`Node ${process.versions.node}: zainstaluj Node 22 LTS lub nowszy (https://nodejs.org)`);
  const tools = {
    git: version("git"),
    gh: version("gh"),
    claude: version("claude"),
    codex: version("codex"),
    agy: version("agy"),
  };
  tools.git ? ok(`git: ${tools.git}`) : warn("brak git: https://git-scm.com/downloads");
  tools.gh ? ok(`GitHub CLI: ${tools.gh}`) : warn("brak GitHub CLI (gh): https://cli.github.com (potem: gh auth login --web)");
  const antigravityInstalled = Boolean(tools.agy) || existsSync(join(homeDir(), ".gemini"));
  const agents = {
    claude: Boolean(tools.claude) || existsSync(join(homeDir(), ".claude")),
    codex: Boolean(tools.codex) || existsSync(join(homeDir(), ".codex")),
    antigravity: antigravityInstalled,
  };
  for (const [name, found] of Object.entries(agents)) {
    found ? ok(`${name}: wykryty`) : info(`${name}: nie wykryto (konfiguracja i tak powstanie, przyda się po instalacji)`);
  }
  if (!agents.claude && !agents.codex && !agents.antigravity) {
    warn("nie wykryto żadnego agenta kodującego: zainstaluj Claude Code albo Codex (jedno wystarczy)");
  }

  console.log("\n2. Projekt Supabase");
  let ref = supabaseRefFromEnvFile();
  if (ref) ok(`projekt z web/.env.local: ${ref}`);
  else if (!CHECK_ONLY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(
      "    Wklej adres projektu Supabase (Settings → Data API, np. https://abcd.supabase.co) albo Enter, by pominąć: ",
    );
    rl.close();
    ref = refFromInput(answer);
    ref ? ok(`projekt: ${ref}`) : warn("pomijam Supabase: uzupełnij web/.env.local i uruchom automat ponownie");
  } else warn("brak NEXT_PUBLIC_SUPABASE_URL w web/.env.local");

  console.log("\n3. Serwery MCP dla agentów");
  if (CHECK_ONLY) {
    for (const file of [".mcp.json", ".codex/config.toml", ".agents/mcp_config.json"]) {
      existsSync(join(ROOT, file)) ? ok(`${file} jest`) : warn(`${file} brak (uruchom bez --sprawdz)`);
    }
  } else if (ref) {
    writeJson(".mcp.json", claudeConfig(ref));
    writeCodex(".codex/config.toml", codexServers(ref));
    writeJson(".agents/mcp_config.json", antigravityConfig(ref));
  } else warn("bez projektu Supabase nie zapisuję konfiguracji");

  console.log("\n4. Skille");
  checkSkills();

  console.log("\n5. Token GitHuba (serwer MCP GitHuba w Claude Code i Codex)");
  if (process.env.GITHUB_PERSONAL_ACCESS_TOKEN) ok("zmienna GITHUB_PERSONAL_ACCESS_TOKEN jest ustawiona");
  else {
    warn("brak zmiennej GITHUB_PERSONAL_ACCESS_TOKEN");
    info("Utwórz token: GitHub → Settings → Developer settings → Fine-grained tokens → dostęp tylko do repozytorium projektu.");
    info(WINDOWS ? 'Potem w PowerShell: setx GITHUB_PERSONAL_ACCESS_TOKEN "TWÓJ_TOKEN" i otwórz terminal ponownie.' : 'Potem dopisz do ~/.zshrc: export GITHUB_PERSONAL_ACCESS_TOKEN="TWÓJ_TOKEN"');
    info("Nie wklejaj tokenu do czatu z agentem ani do plików projektu.");
  }

  console.log("\n6. Logowanie w przeglądarce (raz na komputer)");
  info("Claude Code: uruchom `claude` w tym folderze, zatwierdź serwery projektu, wpisz /mcp i przy supabase oraz vercel wybierz Authenticate.");
  info("Codex: `codex mcp login supabase`, potem `codex mcp login vercel` (pierwsze uruchomienie: zaufaj projektowi).");
  info("Antigravity: otwórz folder projektu, Customizations → MCP Servers, przy supabase i vercel kliknij Authenticate.");
  info("GitHub dla wszystkich agentów przez terminal: `gh auth login --web`.");
  info("Playwright przy pierwszym użyciu pobierze przeglądarkę (to może potrwać minutę).");

  console.log("\nGotowe. Sprawdzenie w każdej chwili: node setup/integracje.mjs --sprawdz\n");
}

main().catch((error) => {
  console.error(`\nAutomat się zatrzymał: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
