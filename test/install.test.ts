// One-step ChatGPT/Codex setup: `reichman-courses-connector install`.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withoutOurServer } from "../extension/server/install";

const BUNDLE = join(process.cwd(), "dist", "extension", "server", "index.js");

describe("install for ChatGPT / Codex", () => {
  it("removes only our server table from config.toml", () => {
    const toml = `model = "x"\n\n[mcp_servers.other]\ncommand = "a"\n\n[mcp_servers.reichman]\ncommand = "old"\n\n[mcp_servers.reichman.env]\nA = "1"\n\n[profiles.p]\nk = 1\n`;
    const out = withoutOurServer(toml);
    expect(out).toContain("[mcp_servers.other]");
    expect(out).toContain("[profiles.p]");
    expect(out).not.toContain("reichman");
  });

  it.skipIf(!existsSync(BUNDLE))("writes an absolute-path entry, keeps other settings, and is idempotent", () => {
    const codexHome = mkdtempSync(join(tmpdir(), "codex-"));
    const dataDir = mkdtempSync(join(tmpdir(), "runi-data-"));
    writeFileSync(join(codexHome, "config.toml"), `model = "gpt"\n\n[mcp_servers.other]\ncommand = "x"\n`);
    // A stand-in `claude` CLI that records how it was called.
    const fakeClaude = join(codexHome, "fake-claude.sh");
    writeFileSync(fakeClaude, `#!/bin/sh\necho "$@" >> "${join(codexHome, "claude-calls.txt")}"\n`, { mode: 0o755 });
    const env = { ...process.env, CODEX_HOME: codexHome, RUNI_DATA_DIR: dataDir, RUNI_NO_SELF_UPDATE: "1", RUNI_CLAUDE_BIN: fakeClaude, RUNI_CLAUDE_DESKTOP_DIR: join(codexHome, "no-claude") };
    const out = execFileSync(process.execPath, [BUNDLE, "install"], { env, encoding: "utf8" });
    expect(out).toContain("✓ ChatGPT app");
    expect(out).toContain("Claude app: not found");
    expect(out).toContain("Claude Code");
    execFileSync(process.execPath, [BUNDLE, "install"], { env, encoding: "utf8" }); // twice
    const config = readFileSync(join(codexHome, "config.toml"), "utf8");
    expect(config.match(/\[mcp_servers\.reichman\]/g)).toHaveLength(1);
    expect(config).toContain(`command = ${JSON.stringify(process.execPath)}`);
    expect(config).toContain(JSON.stringify(join(dataDir, "app", "runi-connector.js")));
    expect(config).toContain("[mcp_servers.other]");
    expect(config).toContain('model = "gpt"');
    expect(existsSync(join(dataDir, "app", "runi-connector.js"))).toBe(true);
    const calls = readFileSync(join(codexHome, "claude-calls.txt"), "utf8");
    expect(calls).toContain(`mcp add --transport stdio --scope user reichman -- ${process.execPath} ${join(dataDir, "app", "runi-connector.js")}`);
    execFileSync(process.execPath, [BUNDLE, "uninstall"], { env, encoding: "utf8" });
    expect(readFileSync(join(codexHome, "claude-calls.txt"), "utf8").trim().split("\n").pop()).toBe("mcp remove reichman --scope user");
    expect(readFileSync(join(codexHome, "config.toml"), "utf8")).not.toContain("reichman");
  });

  it.skipIf(!existsSync(BUNDLE))("adds the Claude desktop app without touching its other settings, and undoes it", () => {
    const desktop = mkdtempSync(join(tmpdir(), "claude-"));
    const file = join(desktop, "claude_desktop_config.json");
    const env = { ...process.env, CODEX_HOME: mkdtempSync(join(tmpdir(), "codex-")), RUNI_DATA_DIR: mkdtempSync(join(tmpdir(), "runi-data-")), RUNI_CLAUDE_BIN: "/nonexistent", RUNI_CLAUDE_DESKTOP_DIR: desktop };
    const run = (what: string) => execFileSync(process.execPath, [BUNDLE, what], { env, encoding: "utf8" });
    const read = () => JSON.parse(readFileSync(file, "utf8"));
    const before = { preferences: { theme: "dark" }, mcpServers: { other: { command: "x", args: ["1"] } } };
    writeFileSync(file, JSON.stringify(before));
    expect(run("install")).toContain("✓ Claude app\n");
    run("install");
    expect(read().preferences).toEqual(before.preferences);
    expect(read().mcpServers.other).toEqual(before.mcpServers.other);
    expect(read().mcpServers.reichman).toEqual({ command: process.execPath, args: [join(env.RUNI_DATA_DIR, "app", "runi-connector.js")] });
    run("uninstall");
    expect(read()).toEqual(before);

    // A file it can't read is left exactly as it was.
    writeFileSync(file, "{ broken");
    expect(run("install")).toContain("left alone");
    expect(readFileSync(file, "utf8")).toBe("{ broken");

    // Already there from the .mcpb: no second copy.
    writeFileSync(file, "{}");
    mkdirSync(join(desktop, "Claude Extensions", "local.mcpb.0xyoyo.reichman-courses"), { recursive: true });
    expect(run("install")).toContain("already installed");
    expect(read()).toEqual({});
  });

  it.skipIf(!existsSync(BUNDLE))("installs and removes only in the apps that were named", () => {
    const desktop = mkdtempSync(join(tmpdir(), "claude-"));
    const codexHome = mkdtempSync(join(tmpdir(), "codex-"));
    const env = { ...process.env, CODEX_HOME: codexHome, RUNI_DATA_DIR: mkdtempSync(join(tmpdir(), "runi-data-")), RUNI_CLAUDE_BIN: "/nonexistent", RUNI_CLAUDE_DESKTOP_DIR: desktop };
    const run = (...args: string[]) => execFileSync(process.execPath, [BUNDLE, ...args], { env, encoding: "utf8", stdio: "pipe" });
    const inClaude = () => existsSync(join(desktop, "claude_desktop_config.json")) && readFileSync(join(desktop, "claude_desktop_config.json"), "utf8").includes("reichman");
    const inChatGpt = () => existsSync(join(codexHome, "config.toml")) && readFileSync(join(codexHome, "config.toml"), "utf8").includes("reichman");
    expect(() => run("install", "claude", "gemini")).toThrow(/Unknown app: gemini/);
    expect([inClaude(), inChatGpt()]).toEqual([false, false]);
    expect(run("install", "claude")).not.toContain("ChatGPT");
    expect([inClaude(), inChatGpt()]).toEqual([true, false]);
    run("install", "chatgpt");
    run("uninstall", "claude");
    expect([inClaude(), inChatGpt()]).toEqual([false, true]);
  });
});
