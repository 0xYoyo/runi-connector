/**
 * Entry point for the Claude Desktop extension (.mcpb) and other local MCP hosts.
 *
 * Sign-in details live in the OS secure store (see credentials.ts), filled in through a local
 * sign-in page (setup-server.ts), not through the host's settings form. On startup:
 *   - if an account is saved, sign in and serve every tool,
 *   - if not, still start (so the tools list appears) and open the sign-in page; tools say
 *     "connect first" until the user signs in, after which they work with no restart.
 *
 * Passwords live only in the OS secure store and this process's memory, and only ever leave
 * to sign in to Reichman (or Piazza). They are never logged.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { Browser } from "../../src/browser";
import { MoodleClient, type MoodleCourse } from "../../src/moodle";
import { MichlolClient } from "../../src/michlol";
import { PanoptoClient, srtToText } from "../../src/panopto";
import { PiazzaAuthError, PiazzaClient } from "../../src/piazza";
import { isHandOffPage, LoginError, navigateThroughLogin, signInToMoodle, type Credentials } from "../../src/reichman-login";
import { PendingActions } from "../../src/actions";
import { SharePointClient } from "../../src/sharepoint";
import type { LibraryLike } from "../../src/library-tools";
import { steadyFetch } from "../../src/steady-fetch";
import { zoomMeetings } from "../../src/zoom";
import { moodlePageText } from "../../src/moodle-extras";
import { DEFAULT_SYLLABUS_URL, harvestSyllabi } from "../../src/syllabi";
import { buildServer, NotConnectedError, type MichlolLike, type PanoptoLike, type PiazzaLike, type UserProps } from "../../src/tools";
import { moodleBaseCandidates } from "./entry-year";
import { testOverride } from "../../src/test-mode";
import { clearCredentials, dataDir, loadCredentials, saveCredentials } from "./credentials";
import { openInBrowser, openOnce, rotateSetupKey, SetupServer } from "./setup-server";
import { runCli } from "./install";
import { legacyOfficeText } from "./legacy-office";
import { removeOldDownloads, runningVersion } from "./updates";

const log = (...parts: unknown[]) => console.error("[reichman]", ...parts); // stdout is the MCP channel

// File-backed cache for syllabus text, matching the KVNamespace shape the shared code expects.
function fileCache(): KVNamespace {
  const dir = dataDir();
  const path = join(dir, "syllabi.json");
  let data: Record<string, string> = {};
  try {
    if (existsSync(path)) data = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    data = {};
  }
  return {
    async get(key: string, type?: "text" | "json") {
      const value = data[key];
      if (value === undefined) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key: string, value: string) {
      data[key] = value;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    },
  } as unknown as KVNamespace;
}

interface Session {
  props: UserProps;
  browser: Browser;
}

// Signs in to Moodle, trying the current academic year then the previous one.
async function signIn(credentials: Credentials): Promise<Session> {
  let lastError: unknown;
  for (const base of moodleBaseCandidates()) {
    try {
      const { moodleToken, browser } = await signInToMoodle(base, credentials);
      const site = await new MoodleClient(base, moodleToken).siteInfo();
      return { props: { moodleToken, moodleBase: base, userId: site.userid, fullName: site.fullname }, browser };
    } catch (error) {
      lastError = error;
      // Once the password has been sent, never try it again against another year's Moodle.
      if (error instanceof LoginError && (error.code === "bad_credentials" || error.afterPassword)) break;
    }
  }
  throw lastError;
}

// Only one connector process signs in to Reichman at a time (Claude Desktop can run several):
// overlapping sign-ins for the same account make Reichman's gateway reload its login page.
async function withSignInLock<T>(run: () => Promise<T>): Promise<T> {
  const path = join(dataDir(), "signin.lock");
  const deadline = Date.now() + 90_000;
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  let held = false;
  while (!held && Date.now() < deadline) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      held = true;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs > 60_000) rmSync(path, { force: true }); // left by a crashed process
      } catch {
        /* gone already */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    return await run();
  } finally {
    if (held) rmSync(path, { force: true });
  }
}

const cleanFilename = (part: string) => part.replace(/[\/\\:*?"<>|\x00-\x1f]/g, "-").replace(/^\.+/, "").trim().slice(0, 150) || "file";

// Saves a course file under the user's home folder (never anywhere else), keeping the original.
async function saveCourseFile(folder: string | undefined, courseName: string, filename: string, bytes: ArrayBuffer): Promise<string | null> {
  const home = homedir();
  const clean = cleanFilename;
  const asked = folder?.trim().replace(/^~(?=$|[\/\\])/, home);
  // "Desktop/Year 2/…" means inside the home folder, not wherever the connector happens to run.
  const target = asked ? (isAbsolute(asked) ? resolvePath(asked) : resolvePath(home, asked)) : join(home, "Downloads", "Reichman", clean(courseName));
  const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);
  if (!inside(target, home)) throw new Error(`can only save inside your home folder (${home}), not ${target}`);
  try {
    mkdirSync(target, { recursive: true });
    // A shortcut (symlink) inside the home folder mustn't lead outside it.
    if (!inside(realpathSync(target), realpathSync(home))) throw new Error(`can only save inside your home folder (${home})`);
    // Never overwrite: the student's copy may have their notes in it. A file that changed on
    // Moodle is saved next to it as "name (updated).ext" (then "(updated 2)", …).
    const name = clean(filename);
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    const candidates = [name, `${stem} (updated)${ext}`, ...Array.from({ length: 20 }, (_, i) => `${stem} (updated ${i + 2})${ext}`)];
    for (const candidate of candidates) {
      const path = join(target, candidate);
      if (!existsSync(path)) {
        writeFileSync(path, Buffer.from(bytes), { flag: "wx" });
        return path;
      }
      if (statSync(path).size === bytes.byteLength) return null; // already have this version
    }
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      throw new Error(
        `not allowed to write to ${target}. On a Mac, allow Claude in System Settings → Privacy & Security → Files and Folders, or pick another folder (e.g. ~/Documents/Reichman).`,
      );
    }
    throw error;
  }
}

// Whether saveCourseFile already saved this file (same name and size) in that folder.
function hasCourseFile(folder: string, filename: string, size: number): boolean {
  const asked = folder.replace(/^~(?=$|[\/\\])/, homedir());
  const dir = isAbsolute(asked) ? resolvePath(asked) : resolvePath(homedir(), asked);
  try {
    return statSync(join(dir, cleanFilename(filename))).size === size;
  } catch {
    return false;
  }
}

// Downloads a Google Drive file that a course page links to (only drive.google.com links, only
// files shared publicly; Drive's own "sign in" or virus-scan pages are reported, not saved).
async function fetchPublicFile(url: string): Promise<{ bytes: ArrayBuffer; filename?: string }> {
  const id = url.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]{20,})$/)?.[1];
  if (!id) throw new Error("only Google Drive file links can be downloaded");
  const base = testOverride("DRIVE_HOST") ?? "https://drive.usercontent.google.com";
  const response = await steadyFetch(`${base}/download?id=${id}&export=download&confirm=t`, { redirect: "follow" });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || type.includes("text/html")) throw new Error("not shared publicly on Google Drive (open it in the browser)");
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const filename = encoded ? decodeURIComponent(encoded) : plain;
  return { bytes: await response.arrayBuffer(), filename };
}

// Reads a file the student wants to submit. Only files inside the home folder, up to 100 MB.
async function readLocalFile(path: string): Promise<{ name: string; bytes: Uint8Array }> {
  const home = homedir();
  const asked = path.trim().replace(/^~(?=$|[\/\\])/, home);
  const full = isAbsolute(asked) ? resolvePath(asked) : resolvePath(home, asked);
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new Error(`File not found: ${full}`);
  }
  const homeReal = realpathSync(home);
  if (!real.startsWith(homeReal + sep)) throw new Error(`Only files inside your home folder (${home}) can be submitted.`);
  const info = statSync(real);
  if (!info.isFile()) throw new Error(`${full} is not a file.`);
  if (info.size > 100 * 1024 * 1024) throw new Error(`${full} is larger than 100 MB.`);
  return { name: basename(real), bytes: new Uint8Array(readFileSync(real)) };
}

// Updates are manual. An auto-updating launcher from an older install may still be running this
// version (it sets RUNI_CHILD or RUNI_LAUNCHED): say so, so the student installs the new .mcpb.
function updatesLine(): string {
  return process.env.RUNI_CHILD || process.env.RUNI_LAUNCHED
    ? "Updates: an older auto-updating install is still running this. Install the latest .mcpb once to switch auto-updates off."
    : "Updates: manual only (nothing is downloaded or changed unless you install a new version).";
}

async function main() {
  const cache = fileCache();
  const ref: { session: Session | null } = { session: null };

  // The sign-in page (started below, before any tool can run).
  let setup!: SetupServer;
  const signInLink = () => setup.url();

  // A tool needs the user to sign in: open the page (at most once in a while) and say so, with
  // the link, so Claude can show it even if the browser didn't come to the front.
  function needSignIn(reason: string, openWindowMs = 5 * 60_000): NotConnectedError {
    openOnce(signInLink(), openWindowMs);
    return new NotConnectedError(
      `${reason} The sign-in page should have opened in the browser. Show the user this link as a clickable link in case it didn't: ${signInLink()}`,
    );
  }

  // Marks a saved password as rejected, but only if it's still the one we tried (another
  // connector process may have saved a new one in the meantime).
  function markRejected(service: "reichman" | "piazza", tried: { password: string }) {
    const creds = loadCredentials();
    if (creds[service]?.password !== tried.password) return;
    saveCredentials({ ...creds, [service === "reichman" ? "reichmanRejected" : "piazzaRejected"]: true });
    log(`${service} rejected the saved password; waiting for the user to sign in again`);
  }

  const REICHMAN_REJECTED =
    "Reichman stopped accepting the saved password (it was probably changed). To avoid locking the account, the connector won't retry it until the user signs in again.";

  let lastProblem: { at: string; message: string } | null = null;

  // Turns a Reichman login failure into what the user should see; marks a wrong password.
  function reichmanFailure(error: unknown, tried: Credentials): Error {
    lastProblem = { at: new Date().toISOString(), message: (error as Error).message };
    if (error instanceof LoginError && error.code === "bad_credentials") {
      markRejected("reichman", tried);
      return needSignIn(REICHMAN_REJECTED, 6 * 3600_000);
    }
    if (error instanceof LoginError && error.code === "mfa_required") {
      return new Error("Reichman asked for a second verification step, which the connector can't do yet.");
    }
    if (error instanceof LoginError) return new Error(`Signing in to Reichman didn't complete (${error.message}). Try again in a minute. [connector v${runningVersion()}]`);
    return new Error(`Couldn't reach Reichman right now (${(error as Error).message}). Check the internet connection and try again.`);
  }

  // Signs in with the saved login. One sign-in at a time: concurrent callers share it.
  let signingIn: Promise<UserProps> | null = null;
  function connectReichman(): Promise<UserProps> {
    signingIn ??= (async () => {
      const creds = loadCredentials();
      if (!creds.reichman) throw needSignIn("No Reichman account is connected yet.");
      if (creds.reichmanRejected) throw needSignIn(REICHMAN_REJECTED, 6 * 3600_000);
      try {
        ref.session = await withSignInLock(() => signIn(creds.reichman!));
      } catch (error) {
        throw reichmanFailure(error, creds.reichman);
      }
      log(`signed in as ${ref.session!.props.fullName} (${ref.session!.props.moodleBase})`);
      return ref.session!.props;
    })().finally(() => (signingIn = null));
    return signingIn;
  }

  // Reuses the current session if there is one (or one being made), else signs in.
  const ensureReichman = (): Promise<UserProps> => (ref.session ? Promise.resolve(ref.session.props) : connectReichman());

  const piazzaHost = testOverride("PIAZZA_HOST");
  // The academic year (Moodle's base URL ends with it); falls back to the current academic year.
  const moodleYear = () =>
    Number(ref.session?.props.moodleBase.match(/\/(\d{4})$/)?.[1] ?? moodleBaseCandidates()[0].match(/\/(\d{4})$/)?.[1] ?? new Date().getFullYear());
  const panoptoHost = testOverride("PANOPTO_HOST");
  const michlolHost = testOverride("MICHLOL_HOST");
  const needBrowser = (): Browser => {
    if (!ref.session) throw new Error("Not connected to Reichman.");
    return ref.session.browser;
  };

  // Moodle "external tool" activities (Panopto, Zoom…) in the student's courses, as launch links.
  async function ltiActivities(name: RegExp): Promise<Array<{ course: MoodleCourse; cmid: number; name: string; launchUrl: string }>> {
    const props = await ensureReichman();
    const moodle = new MoodleClient(props.moodleBase, props.moodleToken);
    const found = [];
    for (const course of await moodle.courses(props.userId)) {
      const sections = await moodle.call<Array<{ modules: Array<{ id: number; name: string; modname: string }> }>>("core_course_get_contents", { courseid: course.id });
      for (const m of sections.flatMap((s) => s.modules)) {
        if (m.modname === "lti" && name.test(m.name)) found.push({ course, cmid: m.id, name: m.name, launchUrl: `${props.moodleBase}/mod/lti/launch.php?id=${m.id}` });
      }
    }
    return found;
  }
  const ltiLaunchUrls = async (name: RegExp) => (await ltiActivities(name)).map((a) => a.launchUrl);

  // Runs something with the Moodle web session. When that session has expired, Moodle sends the
  // browser back through the My RUNI gateway, which answers "access not found" for the old,
  // expired gateway session instead of showing its login page (seen live 2026-10-19). Then sign
  // in from scratch (new browser, new sessions) and try once more.
  // The gateway's dead-end page (also seen as the final page of a stale session).
  const isGatewayError = (html: string) => /<title>[^<]*access not found/i.test(html);
  const STALE_GATEWAY = /access not found|F5Networks-SSO-Req|showed its login page again/i;
  async function withMoodleWeb<T>(run: (props: UserProps) => Promise<T>): Promise<T> {
    const props = await ensureReichman();
    try {
      return await withSignInLock(() => run(props));
    } catch (error) {
      if (!(error instanceof LoginError) || error.code !== "unexpected_page" || !STALE_GATEWAY.test(error.message)) throw error;
      log("Moodle web session expired; signing in again");
      const fresh = await connectReichman();
      return withSignInLock(() => run(fresh));
    }
  }

  // Opens a Moodle page with the signed-in web session (signing in again if Moodle forgot it).
  async function openMoodlePage(url: string) {
    const props = await ensureReichman();
    const moodleOrigin = new URL(props.moodleBase).origin;
    if (new URL(url).origin !== moodleOrigin) throw new Error("Only Reichman Moodle pages can be opened.");
    return withMoodleWeb(() =>
      navigateThroughLogin(needBrowser(), url, reichmanCreds() ?? { username: "", password: "" }, (page) => {
        const here = new URL(page.url);
        return (
          page.url.startsWith((ref.session?.props.moodleBase ?? props.moodleBase) + "/") &&
          !/\/login\/index\.php|\/auth\/saml2\//.test(here.pathname) &&
          !isGatewayError(page.text())
        );
      }),
    );
  }
  // Opens an external-tool activity (Zoom, Panopto…) the way clicking it in Moodle does: Moodle
  // posts a signed hand-off form to the tool, which may answer with more hand-off forms.
  async function launchLti(cmid: number) {
    const page = await withMoodleWeb((props) =>
      navigateThroughLogin(needBrowser(), `${props.moodleBase}/mod/lti/launch.php?id=${cmid}`, reichmanCreds() ?? { username: "", password: "" },
        // Done once we've left Moodle and the tool shows a page that isn't another hand-off.
        (p) => !p.url.startsWith((ref.session?.props.moodleBase ?? "") + "/") && !isHandOffPage(p.text()) && !isGatewayError(p.text()),
      ),
    );
    return { url: page.url, html: page.text() };
  }
  const readMoodlePage = async (url: string) => moodlePageText((await openMoodlePage(url)).text());

  const reichmanCreds = () => {
    const creds = loadCredentials();
    return creds.reichmanRejected ? undefined : creds.reichman;
  };

  // The Student Info Station has its own gateway session (My RUNI ties a gateway session to the
  // service it was opened for). Panopto signs in through Moodle's session (provider
  // MoodleProd{year}); "RUNI Account" via the gateway is only a fallback (ACL-denied for students).
  let gatewayClients: { panopto: PanoptoClient; michlol: MichlolClient } | null = null;
  const resetGatewayClients = () => {
    gatewayClients = null;
    libraryClient = null;
  };
  const clientsFor = () => {
    if (!gatewayClients) {
      const gatewayBrowser = new Browser();
      const michlolClient = new MichlolClient(gatewayBrowser, michlolHost, reichmanCreds);
      gatewayClients = {
        michlol: michlolClient,
        panopto: new PanoptoClient(
          [
            {
              // Same as clicking a course's "Panopto" activity in Moodle.
              instance: "Moodle Panopto activity",
              browser: needBrowser,
              // fresh: the Moodle web session expired (see withMoodleWeb); sign in from scratch.
              before: async (fresh) => void (await (fresh ? connectReichman() : ensureReichman())),
              launchUrls: () => ltiLaunchUrls(/panopto/i),
            },
            {
              get instance() {
                return `MoodleProd${moodleYear()}`; // known once Moodle has signed in (before runs first)
              },
              browser: needBrowser,
              before: async () => void (await ensureReichman()),
            },
            { instance: "IDCPROD", browser: () => gatewayBrowser, before: (fresh) => michlolClient.ensureSignedIn(fresh) },
          ],
          moodleYear(),
          panoptoHost,
          reichmanCreds,
        ),
      };
    }
    return gatewayClients;
  };

  // Panopto and Michlol sign in through the My RUNI gateway with the saved login; if that says
  // the password is wrong, handle it like a failed Reichman sign-in.
  async function viaGateway<T>(run: (c: { panopto: PanoptoClient; michlol: MichlolClient }) => Promise<T>): Promise<T> {
    const saved = loadCredentials();
    if (!saved.reichman) throw needSignIn("No Reichman account is connected yet.");
    if (saved.reichmanRejected) throw needSignIn(REICHMAN_REJECTED, 6 * 3600_000);
    const c = clientsFor();
    const tried = saved.reichman;
    try {
      return await withSignInLock(() => run(c));
    } catch (error) {
      if (error instanceof LoginError) throw reichmanFailure(error, tried);
      throw error;
    }
  }

  const panopto: PanoptoLike = {
    search: (q, n) => viaGateway((c) => c.panopto.search(q, n)),
    transcript: (id) => viaGateway((c) => c.panopto.transcript(id)),
    viewerLink: (id, at) => new PanoptoClient(new Browser(), 0, panoptoHost).viewerLink(id, at),
  };
  const michlol: MichlolLike = {
    grades: (year, sem) => viaGateway((c) => c.michlol.grades(year, sem)),
    examSchedule: (year, sem) => viaGateway((c) => c.michlol.examSchedule(year, sem)),
    weeklySchedule: (year, sem) => viaGateway((c) => c.michlol.weeklySchedule(year, sem)),
  };

  // The CS students' library on SharePoint: its own browser session, signed in through Microsoft
  // and My RUNI with the saved login on first use. Moodle and the others aren't affected by it.
  let libraryClient: SharePointClient | null = null;
  const LIBRARY_TIMEOUT_MS = 50_000; // library files are small, so this covers the whole download too
  async function viaLibrary<T>(run: (c: SharePointClient) => Promise<T>): Promise<T> {
    const saved = loadCredentials();
    if (!saved.reichman) throw needSignIn("No Reichman account is connected yet.");
    if (saved.reichmanRejected) throw needSignIn(REICHMAN_REJECTED, 6 * 3600_000);
    libraryClient ??= new SharePointClient(
      new Browser((input, init) => steadyFetch(input, { ...init, signal: AbortSignal.timeout(LIBRARY_TIMEOUT_MS) })),
      reichmanCreds,
      withSignInLock,
      testOverride("SHAREPOINT_HOST"),
    );
    try {
      return await run(libraryClient);
    } catch (error) {
      if (error instanceof LoginError) throw reichmanFailure(error, saved.reichman);
      throw error;
    }
  }
  const library: LibraryLike = {
    list: (refresh) => viaLibrary((c) => c.list(refresh)),
    download: (path) => viaLibrary((c) => c.download(path)),
    webLink: (path) => new SharePointClient(new Browser(), () => undefined).webLink(path),
  };

  let piazzaClient: PiazzaClient | undefined;
  const PIAZZA_REJECTED = "Piazza stopped accepting the saved password (it was probably changed). The connector won't retry it until the user signs in to Piazza again.";
  async function piazzaReady(): Promise<PiazzaClient> {
    const creds = loadCredentials();
    if (!creds.piazza) throw needSignIn("Piazza isn't connected yet (it has its own login).");
    if (creds.piazzaRejected) throw needSignIn(PIAZZA_REJECTED, 6 * 3600_000);
    if (!piazzaClient) {
      const client = new PiazzaClient(new Browser(), piazzaHost);
      try {
        await client.login(creds.piazza.email, creds.piazza.password);
      } catch (error) {
        if (error instanceof PiazzaAuthError) {
          markRejected("piazza", creds.piazza);
          throw needSignIn(PIAZZA_REJECTED, 6 * 3600_000);
        }
        throw new Error(`Couldn't reach Piazza right now (${(error as Error).message}). Try again in a moment.`);
      }
      piazzaClient = client;
    }
    return piazzaClient;
  }
  // A Piazza call that fails because the session ended: sign in again once.
  async function withPiazza<T>(run: (p: PiazzaClient) => Promise<T>): Promise<T> {
    try {
      return await run(await piazzaReady());
    } catch (error) {
      if (!(error instanceof PiazzaAuthError)) throw error;
      piazzaClient = undefined;
      return run(await piazzaReady());
    }
  }
  const piazza: PiazzaLike = {
    get configured() {
      return Boolean(loadCredentials().piazza);
    },
    classes: () => withPiazza((p) => p.classes()),
    findClass: (q) => withPiazza((p) => p.findClass(q)),
    search: (id, q) => withPiazza((p) => p.search(id, q)),
    post: (id, n) => withPiazza((p) => p.post(id, n)),
  };

  const fetchSyllabus = async (course: MoodleCourse) => {
    const attempt = () =>
      harvestSyllabi(cache, needBrowser(), ref.session!.props.moodleBase, [course], reichmanCreds() ?? { username: "", password: "" }, testOverride("SYLLABUS_URL") ?? DEFAULT_SYLLABUS_URL);
    let report = await attempt();
    if (report.failures.length > 0) {
      await connectReichman();
      report = await attempt();
    }
    if (report.failures.length > 0) throw new Error(report.failures.join("; "));
  };

  // Local sign-in page: verifies each login against the real service before saving it.
  setup = new SetupServer({
    verifyReichman: async (username, password) => {
      try {
        ref.session = await signIn({ username, password });
        return { ok: true, name: ref.session!.props.fullName };
      } catch (error) {
        const code = (error as LoginError).code;
        if (code !== "bad_credentials") log("sign-in check failed:", (error as Error).message);
        const message =
          code === "bad_credentials"
            ? "Wrong username or password. Use the same login as Moodle and My RUNI."
            : code === "mfa_required"
              ? "Reichman asked for a second verification step, which isn't supported yet."
              : "Couldn't reach Reichman's login right now. Check your internet connection and try again.";
        return { ok: false, error: message };
      }
    },
    verifyPiazza: async (email, password) => {
      try {
        piazzaClient = new PiazzaClient(new Browser(), piazzaHost);
        await piazzaClient.login(email, password);
        return { ok: true };
      } catch (error) {
        piazzaClient = undefined;
        if (error instanceof PiazzaAuthError) return { ok: false, error: "Wrong Piazza email or password." };
        log("Piazza check failed:", (error as Error).message);
        return { ok: false, error: "Couldn't reach Piazza right now. Try again in a moment." };
      }
    },
    onChange: () => {
      piazzaClient = undefined; // force re-login with new creds next time
      resetGatewayClients();
    },
  });
  await setup.start();

  const server = buildServer(null, cache, {
    onSessionExpired: connectReichman,
    ensureConnected: ensureReichman,
    fetchSyllabus,
    panopto,
    michlol,
    piazza,
    srtToText,
    saveFile: saveCourseFile,
    hasFile: hasCourseFile,
    library,
    legacyOffice: legacyOfficeText,
    fetchPublicFile,
    readMoodlePage,
    readLocalFile,
    launchLti,
    zoomMeetings: async (cmid: number) => zoomMeetings(needBrowser(), await launchLti(cmid)),
    actions: new PendingActions(),
  });

  server.registerTool(
    "connect_account",
    {
      title: "Connect or change your Reichman / Piazza login",
      description:
        "Opens the sign-in page in your browser to connect your Reichman account (and optionally Piazza), or to change or re-enter a login that stopped working. Use this whenever a tool says you're not connected.",
      inputSchema: {},
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async () => {
      const url = await setup.ensureServing();
      openInBrowser(url);
      return {
        content: [
          {
            type: "text" as const,
            text:
              `The sign-in page is opening in the user's browser. Also show them this link as a clickable link, in case the browser didn't come to the front: ${url}\n` +
              `There they can connect or change their Reichman login and add or update Piazza. Once they're done, tools work right away (no restart).\n` +
              `(Connector version ${runningVersion()}.)`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "connector_status",
    {
      title: "Connector status",
      description:
        "Shows the connector's version and whether Reichman, the Student Info Station, Panopto and Piazza are signed in, plus the last sign-in problem. For troubleshooting; doesn't open anything.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const saved = loadCredentials();
      const reichman = !saved.reichman ? "not connected" : saved.reichmanRejected ? "saved password rejected — needs signing in again" : "login saved";
      const piazzaState = !saved.piazza ? "not connected" : saved.piazzaRejected ? "saved password rejected" : piazzaClient ? "signed in" : "login saved";
      const lines = [
        `Connector version: ${runningVersion()}`,
        `Reichman: ${reichman}${ref.session ? `; Moodle signed in (${ref.session.props.moodleBase})` : ""}`,
        `Piazza: ${piazzaState}`,
        ...(libraryClient?.roundUsed ? [`SharePoint library: signed in, ${libraryClient.roundUsed}`] : []),
        updatesLine(),
        lastProblem ? `Last sign-in problem (${lastProblem.at}): ${lastProblem.message}` : "No sign-in problems since the connector started.",
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }] };
    },
  );

  server.registerTool(
    "forget_my_data",
    {
      title: "Delete my saved login and data",
      description:
        "Removes your saved Reichman and Piazza logins and the course data cached on this computer. You'll need to sign in again afterward.",
      inputSchema: { confirm: z.boolean().describe("Must be true; ask the user first.") },
      annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
    },
    async ({ confirm }: { confirm: boolean }) => {
      if (!confirm) return { content: [{ type: "text" as const, text: "Nothing deleted. Ask the user to confirm first." }] };
      clearCredentials();
      rmSync(join(dataDir(), "syllabi.json"), { force: true });
      rotateSetupKey(); // old sign-in links stop working
      ref.session = null;
      piazzaClient = undefined;
      resetGatewayClients();
      return { content: [{ type: "text" as const, text: "Deleted your saved logins and cached course data. Use connect_account to sign in again." }] };
    },
  );

  // Answer Claude right away; sign in in the background (tools wait for it if they need it).
  await server.connect(new StdioServerTransport());
  const version = runningVersion();
  log(`ready (v${version})`);
  const saved = loadCredentials();
  if (!saved.reichman) {
    if (openOnce(setup.url())) log("no account saved; opened the sign-in page");
  } else if (saved.reichmanRejected) {
    if (openOnce(setup.url(), 6 * 3600_000)) log("saved Reichman password was rejected earlier; opened the sign-in page");
  }
  // No sign-in at startup: Claude Desktop may start several copies at once, and they'd all sign
  // in together. Tools sign in on first use, one process at a time (withSignInLock).
}

// `install` / `uninstall` (one-step setup for the ChatGPT app / terminal) run and exit;
// otherwise serve MCP. No automatic updates (removed in 1.7.0, by the owner's choice).
async function start() {
  if (runCli(process.argv, __filename)) return;
  if (!process.env.RUNI_CHILD && !process.env.RUNI_LAUNCHED) removeOldDownloads(dataDir());
  return main();
}

start().catch((error) => {
  log("fatal:", (error as Error).message);
  process.exit(1);
});
