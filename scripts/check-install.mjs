// Used by .github/workflows/installer.yml: reads what the installer registered in the Claude app
// and starts it the same way, then asks it for its tools.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";
const base = windows ? process.env.APPDATA : join(homedir(), "Library", "Application Support");
const fail = (why) => {
  console.error("FAILED:", why);
  process.exit(1);
};

const { command, args } = JSON.parse(readFileSync(join(base, "Claude", "claude_desktop_config.json"), "utf8")).mcpServers.reichman;
console.log("registered:", command, args);
if (command.startsWith(join(base, "runi-connector")) !== (process.argv[2] === "own-node")) fail("the wrong Node.js was registered");
const codex = readFileSync(join(homedir(), ".codex", "config.toml"), "utf8");
if (!codex.includes(JSON.stringify(command))) fail("not registered in Codex");
if (process.env.RUNI_CLAUDE_CALLS) {
  const calls = existsSync(process.env.RUNI_CLAUDE_CALLS) ? readFileSync(process.env.RUNI_CLAUDE_CALLS, "utf8") : "";
  console.log(calls);
  if (!calls.includes(`-- "${command}" `) || !calls.includes(`"${args[0]}"`)) fail("paths with spaces weren't quoted for Claude Code");
}

const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
setTimeout(() => fail("no answer in 30 seconds"), 30_000).unref();
child.on("exit", (code) => fail(`it stopped by itself (${code})`));
let text = "";
child.stdout.on("data", (chunk) => {
  text += chunk;
  const lines = text.split("\n");
  text = lines.pop();
  for (const line of lines) {
    const message = JSON.parse(line);
    if (message.id === 1) {
      console.log("version:", message.result.serverInfo.version);
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "tools/list" });
    } else if (message.id === 2) {
      console.log("tools:", message.result.tools.length);
      if (message.result.tools.length < 25) fail("tools are missing");
      child.removeAllListeners("exit");
      child.kill();
      process.exit(0);
    }
  }
});
send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } });
