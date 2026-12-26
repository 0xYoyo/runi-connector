// The CS students' library on SharePoint: the sign-in route through Microsoft and My RUNI (page
// shapes copied from the live pages, 2026-12-26), listing everything, and downloading.
import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Browser } from "../src/browser";
import { findFiles, matchFolders, SharePointClient, type LibraryFile } from "../src/sharepoint";
import { buildServer } from "../src/tools";

const SP = "https://postidcac.sharepoint.com";
const MS = "https://login.microsoftonline.com";
const SITE = "/sites/ComputerScienceLibrary-StudentsTeam2";
const CREDS = { username: "student", password: "S3cret-Pass!" };
const PROB = "Year B/Semester A/Intro To Probability";

interface Options { kmsi?: boolean; mfa?: boolean; handOver?: string; wrongPassword?: boolean; noAccess?: boolean; hideOne?: boolean; resendTo?: string; unknownPage?: boolean; needs?: "headers" | "plain" | "firefox" | "own name" | "impossible"; refused?: boolean }

// A pretend Microsoft + Reichman + SharePoint, reached through the Browser's fetch function.
function fakeWorld(options: Options = {}) {
  const state = { log: [] as Array<{ method: string; url: string; body: string }>, session: "", sessions: 0 };
  const paths = [
    "Year A", "Year B", "Year B/Semester A", PROB, `${PROB}/Past Exams`, `${PROB}/2023`, `${PROB}/2023/exams`,
    `${PROB}/Past Exams/2024_Test_Moed_A_Sol.pdf`, `${PROB}/Past Exams/2024_Test_Moed_A.pdf`, `${PROB}/2023/exams/מבחן מועד ב.pdf`,
    `${PROB}/2023/lecture 1.pdf`, "Year B/Semester A/Bob's C# notes & 100% tips.txt",
    // enough homework files to need a third page of 5,000
    ...Array.from({ length: 10_100 }, (_, i) => `Year A/hw${i}.pdf`),
  ];
  const isFile = (p: string) => /\.\w{3}$/.test(p);
  const page = (id: string, config: object) =>
    new Response(`<!DOCTYPE html><html><head><title>Redirecting</title><meta name="PageID" content="${id}" /><script>//<![CDATA[\n$Config=${JSON.stringify({ note: "a tricky }; inside", ...config })};\n//]]></script></head><body style="display: none"></body></html>`, { headers: { "content-type": "text/html" } });
  const html = (body: string, status = 200) => new Response(`<html><body>${body}</body></html>`, { status, headers: { "content-type": "text/html" } });
  const go = (location: string, cookie?: string) => new Response(null, { status: 302, headers: { location, ...(cookie ? { "set-cookie": cookie } : {}) } });
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  let plain = false;
  let signedInAtMicrosoft = false;
  const toSharePoint = () => (signedInAtMicrosoft = true) && html(options.refused ? `<form method="POST" action="${SP}/_forms/default.aspx"><input type="hidden" name="error" value="login_required"/><input type="hidden" name="error_description" value="AADSTS50058: secret details"/></form>` : `<form method="POST" name="hiddenform" action="${SP}/_forms/default.aspx"><input type="hidden" name="code" value="c0de"/><input type="hidden" name="id_token" value="t"/><noscript><input type="submit"/></noscript></form>`);

  const fetchFn = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = String(init.body ?? "");
    const headers = (init.headers ?? {}) as Record<string, string>;
    state.log.push({ method, url: input, body });

    if (url.origin === MS) {
      if (url.pathname === "/tenant/oauth2/authorize") {
        plain = !url.searchParams.has("ear_jwk") && !(url.searchParams.get("response_type") ?? "").includes("spa_rt");
        if (!url.searchParams.has("sso_reload")) return page("BssoInterrupt", { urlPost: `${url.pathname}${url.search}&sso_reload=True`, oPostParams: {} });
        if (!url.searchParams.has("domain_hint")) return page("ConvergedSignIn", {});
        if (signedInAtMicrosoft) return toSharePoint();
        return page("redirect.2.0", { desktopSso: { failureRedirectUrl: options.handOver ?? "https://fs365.runi.ac.il/adfs/ls/?username=&wa=wsignin1.0&wctx=abc" } });
      }
      if (url.pathname === "/login.srf" && method === "POST") {
        expect(new URLSearchParams(body).get("wresult")).toBe('<t:Token a="1">ok</t:Token>');
        // Microsoft probes again here and has the page re-post what it just received (seen live).
        if (!url.searchParams.has("sso_reload")) {
          return page("BssoInterrupt", {
            urlPost: `${options.resendTo ?? ""}/login.srf?sso_reload=True`,
            oPostParams: { wa: "wsignin1.0", wresult: "&lt;t:Token a=&quot;1&quot;&gt;ok&lt;/t:Token&gt;", wctx: "abc" },
          });
        }
        if (options.unknownPage) return page("SomethingNew", {});
        if (options.mfa) return page("ConvergedTFA", {});
        return options.kmsi ? page("KmsiInterrupt", { urlPost: "/kmsi", sCtx: "ctx1", sFT: "flow1", canary: "can1", sessionId: "s1" }) : toSharePoint();
      }
      if (url.pathname === "/kmsi" && method === "POST") {
        const f = new URLSearchParams(body);
        return f.get("LoginOptions") === "3" && f.get("ctx") === "ctx1" && f.get("flowToken") === "flow1" && f.get("canary") === "can1" ? toSharePoint() : page("ConvergedError", {});
      }
    }
    if (url.hostname === "fs365.runi.ac.il") return go("https://my.runi.ac.il/my.policy", "MRHSession=1; path=/");
    if (url.hostname === "my.runi.ac.il") {
      if (method === "GET") return html(`<form method="post" action="/my.policy"><input type="text" name="username"><input type="password" name="password"></form>`);
      if (options.wrongPassword) return html("פרטי ההזדהות שמסרת שגויים");
      return html(`<form method="POST" action="${MS}/login.srf"><input type="hidden" name="wa" value="wsignin1.0"><input type="hidden" name="wresult" value="&lt;t:Token a=&quot;1&quot;>ok&lt;/t:Token>"><input type="hidden" name="wctx" value="abc"></form>`);
    }
    if (url.origin === SP) {
      if (url.pathname === "/_forms/default.aspx" && method === "POST") {
        const agent = headers["User-Agent"] ?? "";
        const ok = { headers: headers.Origin === MS && headers["Sec-Fetch-Mode"] === "navigate", plain, firefox: agent.includes("Firefox"), "own name": agent === "reichman-courses-connector", impossible: false }[options.needs ?? "none" as never] ?? true;
        if (!ok) return go(`${MS}/tenant/oauth2/authorize?client_id=sp&state=again&ear_jwk=k&response_type=code%20id_token%20spa_rt`, "nSGt-1=secretvalue; path=/");
        state.session = `fed${++state.sessions}`;
        return go(`${SP}${SITE}/Shared%20Documents/Forms/AllItems.aspx`, `FedAuth=${state.session}; path=/; secure; HttpOnly`);
      }
      const signedIn = state.session !== "" && (headers.Cookie ?? "").includes(`FedAuth=${state.session}`);
      if (url.pathname.endsWith("/AllItems.aspx")) {
        if (!signedIn) return go(`${MS}/tenant/oauth2/authorize?client_id=sp&state=xyz&ear_jwk=k&response_type=code%20id_token%20spa_rt`);
        return options.noAccess ? html("Access denied", 403) : html("Documents");
      }
      if (!signedIn) return new Response("{}", { status: 401 });
      const api = decodeURIComponent(url.pathname);
      const file = api.match(/GetFileByServerRelativePath\(decodedurl='(.*)'\)\/\$value$/)?.[1].replace(/''/g, "'");
      if (file) {
        const name = file.slice(`${SITE}/Shared Documents/`.length);
        return paths.includes(name) ? new Response(`contents of ${name}`, { headers: { "content-type": "application/octet-stream" } }) : new Response("{}", { status: 404 });
      }
      if (api.endsWith("/items")) {
        const top = Number(url.searchParams.get("$top"));
        const from = Number(url.searchParams.get("$skiptoken") ?? 0);
        const value = paths.slice(from, from + top).map((p) => ({ FileRef: `${SITE}/Shared Documents/${p}`, FSObjType: isFile(p) ? 0 : 1, Modified: "2024-01-01T00:00:00Z", ...(isFile(p) ? { File: { Length: String(new TextEncoder().encode(`contents of ${p}`).length) } } : {}) }));
        return json({ value, ...(from + top < paths.length ? { "odata.nextLink": `${SP}${url.pathname}?$top=${top}&$skiptoken=${from + top}` } : {}) });
      }
      if (/GetList\('.*'\)$/.test(api)) return json({ ItemCount: paths.length + (options.hideOne ? 1 : 0) });
    }
    return new Response("not found", { status: 404 });
  };
  return { state, paths, client: new SharePointClient(new Browser(fetchFn), () => CREDS) };
}

const failureOf = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a failure"); }, (e) => e);

describe("signing in to SharePoint", () => {
  for (const kmsi of [false, true]) {
    it(`goes Microsoft → My RUNI → SharePoint${kmsi ? ", answering 'stay signed in?'" : ""}, sending the password once and only to Reichman`, async () => {
      const { client, state } = fakeWorld({ kmsi });
      await client.list();
      const secret = "S3cret-Pass"; // without the "!", which forms and URLs encode differently
      const sent = state.log.filter((r) => r.body.includes(secret) || r.url.includes(secret));
      expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(["POST https://my.runi.ac.il/my.policy"]);
    });
  }

  it("refuses to follow Microsoft to a site that isn't Reichman's", async () => {
    for (const handOver of ["https://evil.example/adfs", "http://fs365.runi.ac.il/adfs", "https://runi.ac.il.evil.example/"]) {
      const { client, state } = fakeWorld({ handOver });
      expect((await failureOf(client.list())).message).toMatch(/isn't Reichman's/);
      expect(state.log.some((r) => r.url.startsWith(handOver))).toBe(false);
    }
  });

  it("tries another way when SharePoint turns the sign-in down, without sending the password again", async () => {
    for (const needs of ["headers", "plain", "firefox", "own name"] as const) {
      const { client, state } = fakeWorld({ needs });
      expect((await client.list()).listed).toBeGreaterThan(10_000);
      expect(state.log.filter((r) => r.body.includes("password=")).length).toBe(1);
      // An expired session goes straight to the way that worked.
      state.session = "expired";
      await client.download("Year A/hw1.pdf");
    }
  });

  it("if nothing works, says what was tried with names only, never values", async () => {
    const { client, state } = fakeWorld({ needs: "impossible" });
    const { message } = await failureOf(client.list());
    for (const way of ["as before", "browser headers", "plain answer", "firefox", "own name"]) expect(message).toContain(way);
    expect(message).toContain("code+id_token");
    expect(message).toContain("nSGt-1(path=/)");
    expect(message).not.toMatch(/c0de|secretvalue|S3cret/);
    expect(state.log.filter((r) => r.body.includes("password=")).length).toBe(1);
  });

  it("reports Microsoft's own reason when it refuses", async () => {
    const { message } = await failureOf(fakeWorld({ refused: true }).client.list());
    expect(message).toContain("login_required, AADSTS50058");
    expect(message).not.toContain("secret details");
  });

  it("never re-posts the sign-in outside Microsoft", async () => {
    const { client, state } = fakeWorld({ resendTo: "https://evil.example" });
    expect((await failureOf(client.list())).message).toMatch(/Unexpected Microsoft form address/);
    expect(state.log.some((r) => r.url.includes("evil"))).toBe(false);
  });

  it("an unknown Microsoft page is named with the route to it, without any sign-in data", async () => {
    const { message } = await failureOf(fakeWorld({ unknownPage: true }).client.list());
    expect(message).toContain("SomethingNew");
    expect(message).toContain("POST login.microsoftonline.com/login.srf 200");
    expect(message).not.toMatch(/Token|S3cret|wctx|\?/);
  });

  it("a wrong password is reported as one and tried once; a second step and a missing permission are named", async () => {
    const wrong = fakeWorld({ wrongPassword: true });
    expect((await failureOf(wrong.client.list())).code).toBe("bad_credentials");
    expect(wrong.state.log.filter((r) => r.body.includes("password=")).length).toBe(1);
    expect((await failureOf(fakeWorld({ mfa: true }).client.list())).code).toBe("mfa_required");
    expect((await failureOf(fakeWorld({ noAccess: true }).client.list())).message).toMatch(/can't open/);
  });
});

describe("the library", () => {
  it("lists every item across all pages, matching SharePoint's own count", async () => {
    const { client, paths } = fakeWorld();
    const index = await client.list();
    expect(index.listed).toBe(paths.length);
    expect(index.reported).toBe(paths.length);
    expect(index.files.length + index.folders.length).toBe(paths.length);
  });

  it("many requests at once sign in once, and an expired session is renewed", async () => {
    const { client, state } = fakeWorld();
    await Promise.all([client.list(), client.download(`${PROB}/2023/lecture 1.pdf`), client.download("Year A/hw1.pdf")]);
    expect(state.sessions).toBe(1);
    state.session = "expired-on-the-server";
    const both = await Promise.all([client.download("Year A/hw1.pdf"), client.download("Year A/hw2.pdf")]);
    expect(both.map((d) => new TextDecoder().decode(d.bytes))).toEqual(["contents of Year A/hw1.pdf", "contents of Year A/hw2.pdf"]);
    expect(state.sessions).toBe(2);
  });

  it("downloads names with quotes, #, & and %", async () => {
    const path = "Year B/Semester A/Bob's C# notes & 100% tips.txt";
    expect(new TextDecoder().decode((await fakeWorld().client.download(path)).bytes)).toBe(`contents of ${path}`);
  });

  it("finds files by words in either language, and folders by course name", () => {
    const files = ["P/מבחן מועד ב פתרון.pdf", "P/2024_Test_Moed_A_Sol.pdf", "P/console output.txt", "P/Moed2025.pdf"].map((path) => ({ path, size: 1, modified: "" }) as LibraryFile);
    expect(findFiles(files, "exam solution").map((f) => f.path)).toEqual(["P/מבחן מועד ב פתרון.pdf", "P/2024_Test_Moed_A_Sol.pdf"]);
    expect(findFiles(files, "exam 2025").map((f) => f.path)).toEqual(["P/Moed2025.pdf"]);
    expect(matchFolders([PROB, `${PROB}/old probability`, "To sort/Probability 2021"], "probability")).toEqual([PROB, "To sort/Probability 2021"]);
  });
});

describe("the library's tools", () => {
  let saved: Map<string, number>;
  let world: ReturnType<typeof fakeWorld>;
  let call: (name: string, args?: Record<string, unknown>) => Promise<string>;
  const start = async (options: Options = {}) => {
    saved = new Map();
    world = fakeWorld(options);
    const server = buildServer(null, {} as KVNamespace, {
      library: world.client,
      saveFile: async (folder, _course, name, bytes) => { saved.set(`${folder}/${name}`, bytes.byteLength); return `${folder}/${name}`; },
      hasFile: (folder, name, size) => saved.get(`${folder}/${name}`) === size,
    });
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    call = async (name, args = {}) => ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content.map((c) => c.text).join("\n");
  };
  beforeEach(() => start());

  it("browse_library lists everything under a course, whatever its folders look like", async () => {
    const out = await call("browse_library", { folder: "intro to probability" });
    expect(out).toContain("4 files under");
    for (const name of ["2024_Test_Moed_A_Sol.pdf", "2024_Test_Moed_A.pdf", "מבחן מועד ב.pdf", "lecture 1.pdf"]) expect(out).toContain(name);
    expect(out).toContain("Library fully listed");
  });

  it("a long listing comes in parts that add up to every file", async () => {
    let out = "";
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const part = await call("browse_library", { folder: "Year A", offset });
      out += part.replace(/\n\n\[(NOT|Part|Last)[\s\S]*$/, "");
      offset = part.includes("NOT complete") ? Number(part.match(/offset=(\d+)/)![1]) : undefined;
    }
    expect(new Set(out.match(/hw\d+\.pdf/g)).size).toBe(10_100);
  });

  it("says so when SharePoint has more than it returned", async () => {
    await start({ hideOne: true });
    expect(await call("browse_library")).toMatch(/may be hidden or missing/);
  });

  it("download_library_files keeps subfolders and doesn't fetch saved files again", async () => {
    const out = await call("download_library_files", { folder: "Intro To Probability", query: "exam" });
    expect(out).toContain("Saved 3 of 3");
    expect(saved.has(`~/Downloads/Reichman/Library/${PROB}/2023/exams/מבחן מועד ב.pdf`)).toBe(true);
    const before = world.state.log.length;
    expect(await call("download_library_files", { folder: "Intro To Probability", query: "exam" })).toContain("3 were already there");
    expect(world.state.log.length).toBe(before);
  });

  it("read_library_file reads by name, and asks when a name is ambiguous", async () => {
    expect(await call("read_library_file", { path: "Bob's C# notes & 100% tips.txt" })).toContain("contents of");
    expect(await call("read_library_file", { path: "2024_Test" })).toContain("matches 2 files");
  });
});
