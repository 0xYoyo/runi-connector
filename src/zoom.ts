// Zoom meetings from a course's "Zoom" activity in Moodle. That activity opens Zoom's LTI app
// (applications.zoom.us/lti/rich), a JavaScript page that lists meetings through its own API
// (read from the app's public script, 2026-10-19):
//   GET /api/v1/lti/rich/meeting/{upComing|history}/COURSE/all?page=1&total=0&lti_scid=<scid>
// where scid comes from the page (window.appConf.page.scid), and the XSRF-TOKEN cookie is sent
// back as the X-XSRF-TOKEN header (axios defaults). Read-only.

import type { Browser } from "./browser";
import { testMode } from "./test-mode";

// Zoom lists its times in UTC with no label ("2026-12-30 07:45:00" is the 09:45 class; checked
// against the timetable 2026-12-26). Shown in Israel time. Any other format is left as it is.
export function israelTime(value: string): string {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(value)) return value;
  return new Date(`${value.replace(" ", "T")}Z`).toLocaleString("en-GB", {
    timeZone: "Asia/Jerusalem", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export interface ZoomMeeting {
  topic: string;
  when: string;
  joinUrl: string | null;
  meetingNumber: string | null;
}

export interface ZoomMeetings {
  upcoming: ZoomMeeting[];
  previous: ZoomMeeting[];
  /** Field names of an item, when the reply had a shape we didn't recognise (no values). */
  unrecognised?: string;
}

const pick = (o: Record<string, unknown>, names: string[]) => {
  for (const n of names) if (o[n] !== undefined && o[n] !== null && o[n] !== "") return o[n];
  return undefined;
};

// The first array of objects anywhere in the reply (Zoom wraps lists as result.list or similar).
function findList(value: unknown, depth = 0): Array<Record<string, unknown>> | null {
  if (depth > 4 || !value || typeof value !== "object") return null;
  if (Array.isArray(value)) return value.length && typeof value[0] === "object" ? (value as Array<Record<string, unknown>>) : value.length === 0 ? [] : null;
  for (const v of Object.values(value)) {
    const found = findList(v, depth + 1);
    if (found) return found;
  }
  return null;
}

function toMeeting(item: Record<string, unknown>): ZoomMeeting {
  const number = pick(item, ["meetingNumber", "meetingId", "meeting_id", "number", "id"]);
  const url = pick(item, ["joinUrl", "join_url", "joinURL", "meetingUrl", "url"]);
  const when = pick(item, ["startTimeStr", "startTimeDisplay", "startTime", "start_time", "time", "startDate"]);
  const duration = pick(item, ["duration"]);
  return {
    topic: String(pick(item, ["topic", "title", "meetingTopic", "name"]) ?? "(untitled)"),
    when: `${israelTime(String(when ?? ""))}${duration ? ` (${duration} min)` : ""}`.trim(),
    joinUrl: typeof url === "string" && /^https:\/\/[\w.-]*zoom\.us\//.test(url) ? new URL(url).href : number ? `https://zoom.us/j/${String(number).replace(/\D/g, "")}` : null,
    meetingNumber: number ? String(number) : null,
  };
}

export async function zoomMeetings(browser: Browser, page: { url: string; html: string }): Promise<ZoomMeetings> {
  const pageUrl = new URL(page.url);
  if (!/(^|\.)zoom\.us$/.test(pageUrl.hostname) && !(testMode() && pageUrl.hostname === "127.0.0.1")) {
    throw new Error(`the Zoom activity opened ${pageUrl.host}, not Zoom`);
  }
  const scid = page.html.match(/["']?scid["']?\s*:\s*["']([^"']+)["']/)?.[1];
  if (!scid) throw new Error("the Zoom page had no session id (scid)");
  // Read fresh each call: Zoom may set (or rotate) the token cookie on its API replies.
  const xsrfFor = (url: URL) =>
    browser.jar
      .headerFor(url)
      .split("; ")
      .find((c) => c.startsWith("XSRF-TOKEN="))
      ?.slice("XSRF-TOKEN=".length);

  // Zoom's own anti-forgery token, as on its other sites: POST /csrf_js answers
  // "ZOOM-CSRFTOKEN:<token>" (or a token in the page itself); it's sent back as a header.
  let zoomCsrf: string | undefined =
    page.html.match(/["'](?:csrfToken|csrf_token|zmCsrfToken)["']\s*:\s*["']([^"']+)["']/)?.[1] ??
    page.html.match(/<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)["']/i)?.[1];
  if (!zoomCsrf) {
    try {
      const reply = await browser.request(`${pageUrl.origin}/csrf_js`, {
        method: "POST",
        referer: page.url,
        headers: { "FETCH-CSRF-TOKEN": "1", "X-Requested-With": "XMLHttpRequest", Accept: "*/*" },
      });
      zoomCsrf = reply.text().match(/ZOOM-CSRFTOKEN\s*:\s*([\w-]+)/i)?.[1];
    } catch {
      /* not available here */
    }
  }

  // The headers Zoom's app sends on every API call, from window.appConf.ajaxHeaders
  // ([{key: "X-XSRF-TOKEN", value: "…"}, …]; found in its main.js 2026-10-19).
  const ajaxHeaders: Record<string, string> = {};
  const block = page.html.match(/ajaxHeaders["']?\s*[:=]\s*(\[[\s\S]*?\])/)?.[1] ?? "";
  for (const m of block.matchAll(/["']?key["']?\s*:\s*["']([\w-]+)["']\s*,\s*["']?value["']?\s*:\s*["']([^"']*)["']/g)) ajaxHeaders[m[1]] = m[2];

  const list = async (type: "upComing" | "history") => {
    const url = `${pageUrl.origin}/api/v1/lti/rich/meeting/${type}/COURSE/all?page=1&total=0&lti_scid=${encodeURIComponent(scid)}`;
    const get = async () => {
      const xsrf = xsrfFor(new URL(url));
      const reply = await browser.request(url, {
        referer: page.url,
        headers: {
          Accept: "application/json, text/plain, */*",
          "X-Requested-With": "XMLHttpRequest",
          ...(xsrf ? { "X-XSRF-TOKEN": decodeURIComponent(xsrf) } : {}),
          ...(zoomCsrf ? { "ZOOM-CSRFTOKEN": zoomCsrf } : {}),
          ...ajaxHeaders,
        },
      });
      try {
        return JSON.parse(reply.text()) as unknown;
      } catch {
        throw new Error(`Zoom's meeting list answered HTTP ${reply.status} without data`);
      }
    };
    let data = await get();
    // A CSRF refusal on the first call usually just set the token cookie: try once more with it.
    if ((data as { errorCode?: unknown } | null)?.errorCode === "csrf") data = await get();
    const items = findList(data);
    return { items, data };
  };

  const upcoming = await list("upComing");
  const previous = await list("history").catch(() => ({ items: [] as Array<Record<string, unknown>>, data: null }));
  const result: ZoomMeetings = {
    upcoming: (upcoming.items ?? []).map(toMeeting),
    previous: (previous.items ?? []).slice(0, 5).map(toMeeting),
  };
  const err = upcoming.data as { status?: unknown; errorCode?: unknown; errorMessage?: unknown; code?: unknown } | null;
  if (err && err.status === false) {
    // Zoom said no: report its own error code and message (no session data).
    // Cookie names only (never values), to see which token Zoom expects.
    const names = browser.jar.headerFor(pageUrl).split("; ").map((c) => c.split("=")[0]).filter(Boolean).join(",");
    // Names only (never values): which settings the page declares and which tags it has.
    const confKeys = [...new Set([...page.html.matchAll(/["']([A-Za-z_]{3,40})["']\s*:/g)].map((m) => m[1]))].slice(0, 60).join(",");
    const metas = [...page.html.matchAll(/<meta[^>]+name=["']([^"']+)["']/gi)].map((m) => m[1]).join(",");
    const inline = [...page.html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].length).join(",");
    result.unrecognised =
      `Zoom error ${String(err.errorCode ?? err.code ?? "?")}: ${String(err.errorMessage ?? "").slice(0, 200)} ` +
      `(cookies: ${names || "none"}; csrf token: ${zoomCsrf ? "found" : "none"}; app headers: ${Object.keys(ajaxHeaders).join(",") || "none"}; page keys: ${confKeys || "-"}; meta: ${metas || "-"}; inline scripts: ${inline || "-"})`;
    return result;
  }
  if (!upcoming.items) {
    // Unknown shape: report the keys (never values) so the parser can be fixed.
    const keys = (v: unknown, d = 0): string =>
      v && typeof v === "object" && d < 3 ? `{${Object.entries(v).map(([k, x]) => `${k}${typeof x === "object" ? ":" + keys(x, d + 1) : ""}`).join(",")}}` : "";
    result.unrecognised = keys(upcoming.data);
  }
  return result;
}
