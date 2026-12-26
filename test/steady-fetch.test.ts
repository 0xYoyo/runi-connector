// A bad connection: what is retried, what must never be, and what the student is told.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Browser } from "../src/browser";
import { MoodleClient } from "../src/moodle";
import { steadyFetch } from "../src/steady-fetch";

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});
type Handler = (n: number, req: IncomingMessage, res: ServerResponse) => void;
// n counts requests from 1.
async function serve(handler: Handler) {
  const seen = { count: 0 };
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => handler(++seen.count, req, res));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
}
const drop: Handler = (_n, req) => void req.socket.destroy();
const dropFirst: Handler = (n, req, res) => (n === 1 ? req.socket.destroy() : res.end("[]"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a dropped connection", () => {
  it("is tried once more for pages, Moodle reads and file downloads", async () => {
    let s = await serve(dropFirst);
    expect((await new Browser().request(`${s.base}/page`)).status).toBe(200);
    expect(s.seen.count).toBe(2);
    server!.close();
    s = await serve(dropFirst);
    expect(await new MoodleClient(s.base, "t").call("core_enrol_get_users_courses")).toEqual([]);
    expect(s.seen.count).toBe(2);
    server!.close();
    s = await serve(dropFirst);
    await new MoodleClient(s.base, "t").downloadFile(`${s.base}/pluginfile.php/1/a.pdf`);
    expect(s.seen.count).toBe(2);
  });

  it("never sends a login form, a submission, a forum post or an upload twice", async () => {
    const { base, seen } = await serve(drop);
    const moodle = new MoodleClient(base, "t");
    const sends = [
      () => new Browser().request(`${base}/my.policy`, { method: "POST", body: new URLSearchParams({ password: "x" }) }),
      () => moodle.call("mod_assign_save_submission"),
      () => moodle.call("mod_assign_submit_for_grading"),
      () => moodle.call("mod_forum_add_discussion_post"),
      () => moodle.uploadDraftFile("a.pdf", new Uint8Array([1])),
    ];
    for (const [i, send] of sends.entries()) {
      await expect(send()).rejects.toThrow(/connection to 127\.0\.0\.1:\d+ failed/);
      await sleep(600);
      expect(seen.count).toBe(i + 1);
    }
  });

  it("the error names the site but never the address, which can hold a token", async () => {
    const { base } = await serve(drop);
    const error = await steadyFetch(`${base}/x?token=SECRET`).catch((e) => e);
    expect(error.message).toContain("127.0.0.1");
    expect(error.message).not.toContain("SECRET");
  });
});

describe("a stalled connection", () => {
  it("a second request takes over when the first never answers", async () => {
    const { base, seen } = await serve((n, _req, res) => void (n > 1 && res.end("second")));
    const response = await steadyFetch(base, {}, { overlap: true, secondAfterMs: 50, answerWithinMs: 2000 });
    expect(await response.text()).toBe("second");
    expect(seen.count).toBe(2);
  });

  it("a slow first answer is still used", async () => {
    const { base } = await serve((n, _req, res) => void (n === 1 && setTimeout(() => res.end("slow but fine"), 200)));
    const response = await steadyFetch(base, {}, { overlap: true, secondAfterMs: 50, answerWithinMs: 2000 });
    expect(await response.text()).toBe("slow but fine");
  });

  it("says so when there's no answer at all", async () => {
    const { base } = await serve(() => {});
    await expect(steadyFetch(base, {}, { answerWithinMs: 100 })).rejects.toThrow(/didn't answer in time/);
  });

  it("doesn't cut off a download that has started, however long it takes", async () => {
    const { base } = await serve((_n, _req, res) => {
      res.write("start ");
      setTimeout(() => res.end("end"), 400);
    });
    expect(await (await steadyFetch(base, {}, { answerWithinMs: 100, overlap: true, secondAfterMs: 50 })).text()).toBe("start end");
  });
});
