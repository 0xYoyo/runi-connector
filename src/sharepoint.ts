// The computer-science students' library on SharePoint: summaries, past exams and solutions that
// students collected, in folders with no fixed layout. Read-only.
//
// Instead of searching (which returns only the top matches), the whole library is listed once
// (~10,700 items on 2026-12-26, 5,000 per page) and every question is answered from that list, so
// a folder's contents are always complete. SharePoint also reports its own item count, which is
// compared with the list.

import { parseForms, type Browser, type Page } from "./browser";
import { microsoftStep } from "./microsoft-login";
import { isReichmanHost, LoginError, navigateThroughLogin, WRONG_DETAILS, type Credentials } from "./reichman-login";

export const LIBRARY_HOST = "https://postidcac.sharepoint.com";
const SITE = "/sites/ComputerScienceLibrary-StudentsTeam2";
const ROOT = `${SITE}/Shared Documents`;
const PAGE_SIZE = 5000;
const FRESH_FOR_MS = 30 * 60_000;

export interface LibraryFile {
  path: string; // inside the library, e.g. "Year B/Semester A/Algorithms/2024/exam.pdf"
  size: number;
  modified: string; // ISO date
}

export interface LibraryIndex {
  files: LibraryFile[];
  folders: string[];
  listed: number; // items received
  reported: number; // items SharePoint says there are
}

interface RawItem {
  FileRef: string;
  FSObjType: number;
  Modified: string;
  File?: { Length?: string | number };
}

const JSON_HEADERS = { Accept: "application/json;odata=nometadata" };

class SessionEnded extends Error {}

interface Round {
  name: string;
  headers: boolean; // send Origin / Sec-Fetch-* like a browser
  plainAnswer?: boolean; // ask Microsoft for the ordinary, unencrypted answer
  agent?: string;
}
const ROUNDS: Round[] = [
  { name: "as before", headers: false },
  { name: "browser headers", headers: true },
  { name: "plain answer", headers: true, plainAnswer: true },
  { name: "firefox", headers: true, agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0" },
  { name: "own name", headers: false, agent: "reichman-courses-connector" },
];

const shortName = (name: string) => name.slice(0, 10);
// "nSGt-AB12(/ ; Secure ; SameSite=None)": a cookie's name and settings, without its value.
function describeCookie(header: string): string {
  const [pair, ...settings] = header.split(";").map((part) => part.trim());
  const empty = pair.endsWith("=") ? "[empty]" : "";
  return `${shortName(pair.split("=")[0])}${empty}(${settings.filter((x) => /^(path|domain|expires|max-age|samesite|partitioned)/i.test(x)).join("; ")})`;
}

export class SharePointClient {
  private authed = false;
  private goodRound: Round | null = null;
  /** Which way of signing in SharePoint accepted (shown by connector_status). */
  roundUsed = "";
  private signingIn: Promise<void> | null = null;
  private index: { at: number; value: Promise<LibraryIndex> } | null = null;

  constructor(
    private readonly browser: Browser,
    private readonly credentials: () => Credentials | undefined,
    /** Runs a sign-in so that only one happens at a time across the connector's processes. */
    private readonly lock: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
    private readonly host: string = LIBRARY_HOST,
  ) {}

  private signIn(): Promise<void> {
    this.signingIn ??= this.lock(async () => {
      const creds = this.credentials();
      if (!creds) throw new Error("Not connected to Reichman.");
      await this.signInRounds(creds);
      this.authed = true;
    }).finally(() => (this.signingIn = null));
    return this.signingIn;
  }

  // SharePoint can turn down a valid sign-in from Microsoft and ask again. The password is sent in
  // the first round only: Microsoft remembers the sign-in, so later rounds need none. Each round
  // presents the sign-in a little differently until SharePoint takes it.
  private async signInRounds(creds: Credentials) {
    const browser = this.browser;
    const host = new URL(this.host).host;
    const ownAgent = browser.userAgent;
    const notes: string[] = [];
    let cookies: string[] = [];
    browser.jar.clear();
    const traceStart = browser.trace.length;
    const passwordSent = () => browser.trace.slice(traceStart).some((t) => t.method === "POST" && isReichmanHost(t.host.split(":")[0]));
    // For the error message: names and settings of SharePoint's cookies, never their values.
    browser.onCookies = (url, set, status) => {
      if (url.host === host) cookies.push(`${url.pathname.split("/").pop()} ${status}: ${set.map(describeCookie).join(" ") || "no cookies"}`);
    };
    try {
      for (const how of this.goodRound ? [this.goodRound, ...ROUNDS.filter((r) => r !== this.goodRound)] : ROUNDS) {
        browser.navigationHeaders = how.headers;
        browser.userAgent = how.agent ?? ownAgent;
        cookies = [];
        let handed = "";
        const walk = () =>
          navigateThroughLogin(
            browser,
            `${this.host}${encodeURI(ROOT)}/Forms/AllItems.aspx`,
            creds,
            (page) => {
              const url = new URL(page.url);
              if (url.host !== host || !/\/AllItems\.aspx$|\/AccessDenied\.aspx$/i.test(url.pathname)) return false;
              if (page.status === 403 || /AccessDenied/i.test(url.pathname)) throw noAccess();
              return page.status === 200;
            },
            20,
            async (page) => {
              const forms = parseForms(page.text(), page.url);
              if (passwordSent() && forms.some((f) => f.inputs.some((i) => i.type === "password")) && !WRONG_DETAILS.test(page.text())) {
                throw new LoginError("unexpected_page", "Reichman asked for the password a second time, so it wasn't sent again.", true);
              }
              const handOver = forms.find((f) => new URL(f.action).host === host);
              if (handOver && handed) throw new LoginError("unexpected_page", "turned down", true);
              if (handOver) handed = `sent ${Object.keys(handOver.fields).join("+")} with cookies ${browser.jar.namesFor(new URL(handOver.action)).map(shortName).join("+") || "none"}`;
              return microsoftStep(browser, page, how.plainAnswer);
            },
            8,
          );
        try {
          try {
            await walk();
          } catch (error) {
            // My RUNI's gateway sometimes ties a session to another service. Start clean once, but
            // never after the password was sent.
            if (!(error instanceof LoginError) || error.code !== "unexpected_page" || passwordSent()) throw error;
            browser.jar.clear();
            await walk();
          }
          this.goodRound = how;
          this.roundUsed = `${how.name}${notes.length ? ` (after: ${notes.join(" | ")})` : ""}`;
          return;
        } catch (error) {
          if (!(error instanceof LoginError) || error.code !== "unexpected_page" || !passwordSent()) throw error;
          notes.push(`${how.name}: ${error.message.slice(0, 700)}; ${handed || "nothing sent"}; ${cookies.slice(0, 5).join(", ")}`);
        }
      }
    } finally {
      browser.onCookies = undefined;
      browser.navigationHeaders = this.goodRound?.headers ?? false;
      browser.userAgent = this.goodRound?.agent ?? ownAgent;
    }
    throw new LoginError("unexpected_page", `SharePoint turned down the sign-in in every way tried: ${notes.join(" | ")}`, true);
  }

  private async withSession<T>(run: () => Promise<T>): Promise<T> {
    if (!this.authed) await this.signIn();
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof SessionEnded)) throw error;
      if (!this.signingIn) this.authed = false;
      await this.signIn();
      return run();
    }
  }

  private async get(url: string, headers?: Record<string, string>): Promise<Page> {
    const target = new URL(url, this.host);
    if (target.origin !== new URL(this.host).origin) throw new Error("Only the students' library can be read.");
    const page = await this.browser.request(target.toString(), { headers });
    const here = new URL(page.url);
    if (here.origin !== target.origin || page.status === 401 || /\/_forms\/default\.aspx|Authenticate\.aspx/i.test(here.pathname)) {
      throw new SessionEnded("The SharePoint session ended.");
    }
    if (page.status === 403) throw noAccess();
    if (page.status === 429 || page.status === 503) throw new Error("SharePoint is asking to slow down. Try again in a minute.");
    return page;
  }

  private async json<T>(url: string): Promise<T> {
    const page = await this.get(url, JSON_HEADERS);
    if (page.status !== 200) throw new Error(`SharePoint answered HTTP ${page.status}.`);
    try {
      return JSON.parse(page.text()) as T;
    } catch {
      throw new Error("SharePoint sent a web page instead of data.");
    }
  }

  /** Every file and folder in the library (kept for 30 minutes; `refresh` lists it again). */
  list(refresh = false): Promise<LibraryIndex> {
    if (!refresh && this.index && Date.now() - this.index.at < FRESH_FOR_MS) return this.index.value;
    const value = this.withSession(() => this.crawl());
    const entry = { at: Date.now(), value };
    this.index = entry;
    value.catch(() => {
      if (this.index === entry) this.index = null; // don't remember a failure
    });
    return value;
  }

  private async crawl(): Promise<LibraryIndex> {
    const list = `${SITE}/_api/web/GetList('${encodeURI(ROOT)}')`;
    const { ItemCount: reported } = await this.json<{ ItemCount: number }>(`${list}?$select=ItemCount`);
    const items: RawItem[] = [];
    let next: string | undefined = `${list}/items?$select=ID,FileRef,FSObjType,Modified,File/Length&$expand=File&$orderby=ID&$top=${PAGE_SIZE}`;
    while (next) {
      const page: { value: RawItem[]; "odata.nextLink"?: string; "@odata.nextLink"?: string } = await this.json(next);
      items.push(...page.value);
      next = page["odata.nextLink"] ?? page["@odata.nextLink"];
    }
    const inside = (ref: string) => ref.slice(ROOT.length + 1);
    const byPath = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
    return {
      files: items
        .filter((i) => Number(i.FSObjType) === 0)
        .map((i) => ({ path: inside(i.FileRef), size: Number(i.File?.Length ?? 0), modified: i.Modified }))
        .sort((a, b) => byPath(a.path, b.path)),
      folders: items
        .filter((i) => Number(i.FSObjType) === 1)
        .map((i) => inside(i.FileRef))
        .sort(byPath),
      listed: items.length,
      reported,
    };
  }

  /** Downloads one file, by its path inside the library. */
  async download(path: string): Promise<{ bytes: ArrayBuffer; contentType: string }> {
    // A quote is doubled for SharePoint's own syntax, then everything is URL-encoded.
    const name = encodeURIComponent(`${ROOT}/${path}`.replace(/'/g, "''")).replace(/'/g, "%27");
    const page = await this.withSession(() => this.get(`${SITE}/_api/web/GetFileByServerRelativePath(decodedurl='${name}')/$value`, { Accept: "*/*" }));
    if (page.status === 404) throw new Error(`"${path}" isn't in the library any more.`);
    if (page.status !== 200) throw new Error(`SharePoint answered HTTP ${page.status}.`);
    return { bytes: page.body, contentType: page.contentType };
  }

  webLink(path: string): string {
    return `${this.host}${encodeURI(`${ROOT}/${path}`).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
  }
}

function noAccess(): Error {
  return new Error("Your Reichman account can't open the computer-science students' library on SharePoint (it's shared with CS students).");
}

// ---------- finding files ----------

// Students name the same thing many ways, in two languages.
const SAME_WORDS = [
  ["exam", "exams", "test", "tests", "moed", "final", "midterm", "מבחן", "מבחנים", "בחינה", "בחינות", "מועד"],
  ["solution", "solutions", "sol", "sols", "solved", "answers", "פתרון", "פתרונות", "פיתרון", "פתור"],
  ["probability", "הסתברות"],
  ["algorithms", "algo", "אלגוריתמים"],
  ["homework", "hw", "assignment", "תרגיל", "תרגילים", "מטלה"],
  ["summary", "summaries", "סיכום", "סיכומים"],
  ["finance", "מימון"],
];

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/([a-z])(\d)|(\d)([a-z])/g, (_, a, b, c, d) => (a ? `${a} ${b}` : `${c} ${d}`))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Files whose path (folders included) has every word of the query, or another name for it. */
export function findFiles(files: LibraryFile[], query: string): LibraryFile[] {
  const wanted = words(query).map((w) => SAME_WORDS.find((group) => group.includes(w)) ?? [w]);
  if (wanted.length === 0) return [];
  return files.filter((f) => {
    const have = words(f.path);
    // Short words must match whole ("sol" isn't "console"); longer ones may be part of a word (מבחן in המבחן).
    return wanted.every((names) => names.some((n) => have.some((h) => (n.length <= 3 ? h === n : h.includes(n)))));
  });
}

/** The folder a student means: an exact path, else the only folder whose path ends or matches that way. */
export function matchFolders(folders: string[], query: string): string[] {
  const q = query.trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  const exact = folders.filter((f) => f.toLowerCase() === q);
  if (exact.length) return exact;
  const ending = folders.filter((f) => f.toLowerCase().endsWith(`/${q}`));
  if (ending.length) return ending;
  const named = folders.filter((f) => (f.split("/").pop() ?? "").toLowerCase().includes(q));
  // Only the topmost of nested matches: "probability" is the course folder, not each one inside it.
  return named.filter((f) => !named.some((other) => other !== f && f.startsWith(`${other}/`)));
}
