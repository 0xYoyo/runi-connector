// Thin client for Moodle's web-service REST API, using the mobile-app token.

import { steadyFetch, type SteadyOptions } from "./steady-fetch";

export class MoodleSessionExpired extends Error {
  readonly name = "MoodleSessionExpired";
  constructor() {
    super(
      "Your Reichman Moodle access has expired. Sign in again: run `npm run login` (local version), or reconnect the connector.",
    );
  }
}

export class MoodleError extends Error {
  readonly name = "MoodleError";
}

export interface MoodleCourse {
  id: number;
  fullname: string;
  shortname: string;
  courseNumber?: string;
}

// Moodle names its functions by what they do (core_course_get_contents, mod_assign_save_submission):
// only the "get" ones may be asked twice.
const READS_ONLY = /_get_/;

type Params = Record<string, string | number | boolean | Array<string | number>>;

function flatten(params: Params): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      value.forEach((item, index) => body.set(`${key}[${index}]`, String(item)));
    } else {
      body.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
    }
  }
  return body;
}

export class MoodleClient {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchFn: (input: string, init?: RequestInit, options?: SteadyOptions) => Promise<Response> = steadyFetch,
  ) {}

  async call<T>(wsfunction: string, params: Params = {}): Promise<T> {
    const body = flatten(params);
    body.set("wstoken", this.token);
    body.set("wsfunction", wsfunction);
    body.set("moodlewsrestformat", "json");
    // Apply Moodle's text filters, so bilingual names like "<span lang=he>…</span><span lang=en>…</span>"
    // come back as one language (the user's) instead of both glued together.
    body.set("moodlewssettingfilter", "true");

    const response = await this.fetchFn(`${this.baseUrl}/webservice/rest/server.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }, READS_ONLY.test(wsfunction) ? { repeatable: true, overlap: true } : { repeatable: false });
    const raw = await response.text();
    let data: T & { exception?: string; errorcode?: string; message?: string };
    try {
      data = JSON.parse(raw);
    } catch {
      // Not JSON: a login redirect, maintenance page or firewall block. Say which, so it can be fixed.
      const finalUrl = new URL(response.url || this.baseUrl);
      const title = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim().slice(0, 100) ?? "";
      const detail = `HTTP ${response.status}, ${finalUrl.host}${finalUrl.pathname}${response.redirected ? " (after redirect)" : ""}, title "${title}"`;
      console.warn("moodle non-json response", wsfunction, detail, raw.slice(0, 300).replace(/\s+/g, " "));
      throw new MoodleError(`Moodle sent a web page instead of data (${detail}).`);
    }
    if (!response.ok) throw new MoodleError(`Moodle returned HTTP ${response.status}`);
    if (data && typeof data === "object" && "exception" in data && data.exception) {
      if (data.errorcode === "invalidtoken" || data.errorcode === "accessexception") {
        throw new MoodleSessionExpired();
      }
      throw new MoodleError(`${wsfunction}: ${data.message ?? data.errorcode}`);
    }
    return data;
  }

  siteInfo() {
    return this.call<{ userid: number; fullname: string; sitename: string }>(
      "core_webservice_get_site_info",
    );
  }

  async courses(userId: number): Promise<MoodleCourse[]> {
    const raw = await this.call<Array<{ id: number; fullname: string; shortname: string }>>(
      "core_enrol_get_users_courses",
      { userid: userId },
    );
    return raw.map((course) => ({
      id: course.id,
      fullname: course.fullname,
      shortname: course.shortname,
      // Reichman short names look like "Algorithms-77-2027/1 - 2701328"
      courseNumber: course.shortname.match(/-(\d{2,5})-\d{4}\//)?.[1],
    }));
  }

  // Uploads a file to the user's Moodle draft area (for submissions). Returns the draft item id;
  // pass the same id again to add more files to that draft.
  async uploadDraftFile(filename: string, bytes: Uint8Array, itemid = 0): Promise<number> {
    const form = new FormData();
    form.set("token", this.token);
    form.set("filearea", "draft");
    form.set("itemid", String(itemid));
    form.set("file_1", new Blob([new Uint8Array(bytes)]), filename);
    const response = await this.fetchFn(`${this.baseUrl}/webservice/upload.php`, { method: "POST", body: form }, { repeatable: false, answerWithinMs: 10 * 60_000 }); // a big upload takes a while
    const data = (await response.json().catch(() => null)) as
      | Array<{ itemid: number; filename: string }>
      | { error?: string; errorcode?: string }
      | null;
    if (!Array.isArray(data) || !data[0]) {
      const err = data && !Array.isArray(data) ? data : {};
      if (err.errorcode === "invalidtoken") throw new MoodleSessionExpired();
      throw new MoodleError(`Upload of ${filename} failed: ${err.error ?? `HTTP ${response.status}`}`);
    }
    return data[0].itemid;
  }

  // Downloads a file from a Moodle file URL (pluginfile), authenticating with the token.
  async downloadFile(fileUrl: string): Promise<{ bytes: ArrayBuffer; contentType: string }> {
    const url = new URL(fileUrl);
    if (url.origin !== new URL(this.baseUrl).origin) {
      throw new MoodleError("That file is not on Reichman's Moodle.");
    }
    if (url.pathname.includes("/pluginfile.php") && !url.pathname.includes("/webservice/")) {
      url.pathname = url.pathname.replace("/pluginfile.php", "/webservice/pluginfile.php");
    }
    url.searchParams.set("token", this.token);
    const response = await this.fetchFn(url.toString(), {}, { overlap: true });
    if (!response.ok) throw new MoodleError(`Could not download the file (HTTP ${response.status}).`);
    const contentType = response.headers.get("content-type") || "application/octet-stream";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as { errorcode?: string; error?: string };
      if (data.errorcode === "invalidtoken") throw new MoodleSessionExpired();
      throw new MoodleError(data.error ?? "Moodle refused the download.");
    }
    return { bytes: await response.arrayBuffer(), contentType };
  }
}

// Finds a course by Moodle id, course number (e.g. "77"), or part of its name.
export function matchCourse(courses: MoodleCourse[], query: string): MoodleCourse | undefined {
  const q = query.trim().toLowerCase();
  return (
    courses.find((c) => String(c.id) === q) ??
    courses.find((c) => c.courseNumber === q) ??
    courses.find((c) => c.fullname.toLowerCase() === q) ??
    courses.find((c) => c.fullname.toLowerCase().includes(q) || c.shortname.toLowerCase().includes(q))
  );
}
