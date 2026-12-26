// `npx reichman-courses-connector install` — one command that adds the connector to every supported
// app on this computer: the Claude desktop app, the ChatGPT desktop app (Codex) and Claude Code.
//
// It copies this very program into the connector's own data folder and registers it in
// ~/.codex/config.toml (shared by the ChatGPT desktop app, the Codex CLI and IDE extensions)
// using absolute paths to Node and to that copy. Absolute paths matter: apps opened from the
// Dock often can't find a Node installed with nvm/Homebrew. To update, the student runs the same
// command again. The saved login is the same one Claude Desktop uses.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir } from "./credentials";

export const SERVER_NAME = "reichman";

const codexConfigPath = () => join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
const tomlString = (value: string) => JSON.stringify(value); // JSON escapes are valid TOML basic-string escapes

/** Removes our `[mcp_servers.reichman]` table (and its sub-tables) from a config.toml text. */
export function withoutOurServer(toml: string): string {
  const lines = toml.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]\s*(#.*)?$/);
    if (header) skipping = header[1] === `mcp_servers.${SERVER_NAME}` || header[1].startsWith(`mcp_servers.${SERVER_NAME}.`);
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

// On Windows the CLI may be a .cmd file, which only runs through a shell, and the shell needs quotes
// around paths with spaces (C:\Program Files\nodejs\node.exe).
function runClaude(args: string[]) {
  const windows = process.platform === "win32";
  const quoted = (value: string) => (windows && /[\s&()^]/.test(value) ? `"${value}"` : value);
  return spawnSync(quoted(process.env.RUNI_CLAUDE_BIN || "claude"), args.map(quoted), { stdio: "ignore", shell: windows });
}

// Registers the connector with Claude Code (user scope = every project), if Claude Code is
// installed. Uses its own CLI rather than editing its config file.
function registerClaudeCode(command: string, args: string[]): boolean {
  if (runClaude(["--version"]).status !== 0) return false;
  runClaude(["mcp", "remove", SERVER_NAME, "--scope", "user"]);
  const added = runClaude(["mcp", "add", "--transport", "stdio", "--scope", "user", SERVER_NAME, "--", command, ...args]);
  return added.status === 0;
}

// ---------- the Claude desktop app (regular chats) ----------

// Where the app keeps claude_desktop_config.json; the first folder that exists is the one in use.
function claudeDesktopDirs(): string[] {
  if (process.env.RUNI_CLAUDE_DESKTOP_DIR) return [process.env.RUNI_CLAUDE_DESKTOP_DIR]; // tests
  const home = homedir();
  if (process.platform === "darwin") return [join(home, "Library", "Application Support", "Claude")];
  if (process.platform === "win32") {
    return [
      join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "Claude-Data"),
      join(process.env.APPDATA || join(home, "AppData", "Roaming"), "Claude"),
    ];
  }
  return [join(home, ".config", "Claude")];
}

type DesktopResult = "added" | "already" | "not installed" | "unreadable";

function readDesktopConfig(path: string): { mcpServers?: Record<string, unknown> } | null {
  if (!existsSync(path)) return {};
  try {
    const config = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "") || "{}");
    const servers = config?.mcpServers;
    const isObject = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
    return isObject(config) && (servers === undefined || isObject(servers)) ? config : null;
  } catch {
    return null; // never rewrite a file we can't read: it also holds the app's own settings
  }
}
// Written to a second file and swapped in, so a crash can't leave the app's settings half-written.
function writeDesktopConfig(path: string, config: object) {
  const temporary = `${path}.runi-tmp`;
  writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

function registerClaudeDesktop(command: string, args: string[]): DesktopResult {
  const dir = claudeDesktopDirs().find((d) => existsSync(d));
  if (!dir) return "not installed";
  // Already added by double-clicking the .mcpb: a second entry would show every tool twice.
  const extensions = join(dir, "Claude Extensions");
  if (existsSync(extensions) && readdirSync(extensions).some((name) => name.includes("reichman-courses"))) return "already";
  const path = join(dir, "claude_desktop_config.json");
  const config = readDesktopConfig(path);
  if (!config) return "unreadable";
  writeDesktopConfig(path, { ...config, mcpServers: { ...config.mcpServers, [SERVER_NAME]: { command, args } } });
  return "added";
}

function unregisterClaudeDesktop() {
  for (const dir of claudeDesktopDirs()) {
    const path = join(dir, "claude_desktop_config.json");
    const config = existsSync(path) ? readDesktopConfig(path) : null;
    if (!config?.mcpServers || !(SERVER_NAME in config.mcpServers)) continue;
    const { [SERVER_NAME]: _ours, ...others } = config.mcpServers;
    writeDesktopConfig(path, { ...config, mcpServers: others });
  }
}

export function install(selfPath: string): { claudeDesktop: DesktopResult; claudeCode: boolean } {
  // 1. A stable copy of the program (npx's own copy lives in a cache that can be cleared).
  const appDir = join(dataDir(), "app");
  mkdirSync(appDir, { recursive: true, mode: 0o700 });
  const stable = join(appDir, "runi-connector.js");
  copyFileSync(selfPath, stable);

  // 2. Register it with ChatGPT / Codex.
  const configPath = codexConfigPath();
  mkdirSync(join(configPath, ".."), { recursive: true });
  const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const block = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(process.execPath)}`,
    `args = [${tomlString(stable)}]`,
    `startup_timeout_sec = 30`,
  ].join("\n");
  const base = withoutOurServer(existing);
  writeFileSync(configPath, (base ? `${base}\n\n` : "") + block + "\n");

  // 3. And with Claude Code, if it's installed.
  const claudeCode = registerClaudeCode(process.execPath, [stable]);

  // 4. And with the Claude desktop app (regular chats).
  return { claudeDesktop: registerClaudeDesktop(process.execPath, [stable]), claudeCode };
}

export function uninstall(): void {
  const configPath = codexConfigPath();
  if (existsSync(configPath)) writeFileSync(configPath, withoutOurServer(readFileSync(configPath, "utf8")) + "\n");
  runClaude(["mcp", "remove", SERVER_NAME, "--scope", "user"]);
  unregisterClaudeDesktop();
}

/** Handles `install` / `uninstall`; returns true if it did (and the process should exit). */
export function runCli(argv: string[], selfPath: string): boolean {
  const command = argv[2];
  if (command === "install") {
    const { claudeDesktop, claudeCode } = install(selfPath);
    const line = {
      added: "✓ Claude app",
      already: "✓ Claude app (already installed there from the .mcpb file; update it the same way)",
      "not installed": "- Claude app: not found on this computer",
      unreadable: "✗ Claude app: its settings file couldn't be read, so it was left alone. Use the .mcpb file instead",
    }[claudeDesktop];
    process.stdout.write(
      `Reichman Courses is set up in:\n${line}\n✓ ChatGPT app (Work and Codex)\n${claudeCode ? "✓ Claude Code\n" : ""}\n` +
        `Now quit those apps completely, reopen them, and ask: "What's due this week?"\n` +
        `The first time, a sign-in page opens in your browser.\n`,
    );
    return true;
  }
  if (command === "uninstall") {
    uninstall();
    process.stdout.write(`Removed Reichman Courses from Claude and ChatGPT (if you installed the .mcpb file, remove that in Claude's settings). Ask Claude/ChatGPT to "forget my Reichman data" first if you also want your saved login deleted.\n`);
    return true;
  }
  return false;
}
