// Run with the installed app's own Node. --installed also exercises the native
// host and writes a snapshot; use that mode only in a disposable macOS account.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const helpers = dirname(process.execPath);
const feed = join(helpers, "widget-feed");
const dir = await mkdtemp(join(tmpdir(), "widget-install-test-"));
const fixture = fileURLToPath(new URL("moodle-fixture.cjs", import.meta.url));
const due = Math.floor(Date.now() / 60000) * 60 + 3 * 86400;
const env = {
  ...process.env, PATH: dir, RUNI_DATA_DIR: dir, RUNI_CREDENTIALS_BACKEND: "file",
  RUNI_SETUP_PORT: "0", RUNI_NO_BROWSER: "1", RUNI_TEST_MODE: "1",
  NODE_OPTIONS: "--require " + JSON.stringify(fixture), WIDGET_TEST_DUE: String(due),
};
const options = { env, timeout: 45_000 };
try {
  const signedOut = JSON.parse((await run(feed, [], options)).stdout);
  assert.deepEqual(signedOut.tasks, []);
  const setup = spawn(feed, ["--connect"], { ...options, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(setup, "close");
  try {
    const lines = createInterface({ input: setup.stdout });
    const { value } = await lines[Symbol.asyncIterator]().next();
    const url = new URL(value);
    assert.equal(url.hostname, "127.0.0.1");
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Reichman Courses/);
    const saved = await fetch(new URL("/verify-reichman", url), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-setup-nonce": url.searchParams.get("k") },
      body: JSON.stringify({ username: "fixture-student", password: "fixture-password" }),
    });
    assert.equal((await saved.json()).ok, true);
  } finally {
    setup.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0);
  }
  let summary;
  if (process.argv.includes("--installed")) {
    await run(join(helpers, "../MacOS/Courses"), ["--refresh"], options);
    summary = JSON.parse(await readFile(join(homedir(), "Library/Caches/il.runi.studentdesk/latest.json"), "utf8"));
  } else {
    summary = JSON.parse((await run(feed, [], options)).stdout);
  }
  assert.equal(summary.tasks.length, 1);
  assert.equal(summary.tasks[0].title, "Package smoke assignment");
  assert.equal(summary.tasks[0].due, due);
  assert.match(summary.tasks[0].url, /\/mod\/assign\/view\.php\?id=7$/);
  assert.ok(summary.posts == null);
  console.log("Bundled sign-in page, synthetic login and deadline refresh passed with an empty executable PATH.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
