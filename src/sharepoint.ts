// The computer-science students' library on SharePoint: summaries, past exams and solutions that
// students collected, in folders with no fixed layout. Read-only.
//
// Instead of searching (which returns only the top matches), the whole library is listed once
// (~10,700 items on 2026-12-26, 5,000 per page) and every question is answered from that list, so
// a folder's contents are always complete. SharePoint also reports its own item count, which is
// compared with the list.

import { parseForms, type Browser, type Page } from "./browser";
import { microsoftStep } from "./microsoft-login";
import { LoginError, navigateThroughLogin, type Credentials } from "./reichman-login";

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

export class SharePointClient {
  private authed = false;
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
      const host = new URL(this.host).host;
      const handed: string[] = [];
      const walk = () =>
        navigateThroughLogin(
          this.browser,
          `${this.host}${encodeURI(ROOT)}/Forms/AllItems.aspx`,
          creds,
          (page) => {
            const url = new URL(page.url);
            if (url.host !== host || !/\/AllItems\.aspx$|\/AccessDenied\.aspx$/i.test(url.pathname)) return false;
            if (page.status === 403 || /AccessDenied/i.test(url.pathname)) throw noAccess();
            return page.status === 200;
          },
          30,
          async (page) => {
            // Names only, never values: what was handed to SharePoint, in case it isn't accepted.
            const handOver = parseForms(page.text(), page.url).find((f) => new URL(f.action).host === host);
            if (handOver) handed.push(`fields ${Object.keys(handOver.fields).join(",") || "none"}; cookies ${this.browser.jar.namesFor(new URL(handOver.action)).join(",") || "none"}`);
            if (handed.length > 2) throw new LoginError("unexpected_page", `SharePoint didn't accept the sign-in (${handed.join(" | ")}).`, true);
            return microsoftStep(this.browser, page);
          },
          8, // SharePoint may ask for a second round, which passes the same Microsoft pages again
        );
      this.browser.jar.clear();
      try {
        await walk();
      } catch (error) {
        // My RUNI's gateway sometimes ties a session to another service. Start clean once, but
        // never after the password was sent.
        if (!(error instanceof LoginError) || error.code !== "unexpected_page" || error.afterPassword) throw error;
        this.browser.jar.clear();
        await walk();
      }
      this.authed = true;
    }).finally(() => (this.signingIn = null));
    return this.signingIn;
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
