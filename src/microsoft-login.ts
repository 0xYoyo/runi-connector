// Microsoft's half of the SharePoint sign-in. Its pages carry their data in a `$Config` script
// object and move on with JavaScript, so each one is read here instead of run.
//
// Route (read off the live pages 2026-12-26, signed out):
//   SharePoint → login.microsoftonline.com /oauth2/authorize
//     "BssoInterrupt"     a single sign-on probe; its script then opens `urlPost`, or posts
//                         `oPostParams` to it (read from Microsoft's BssoInterrupt_Core script)
//     "ConvergedSignIn"   "pick an account"; skipped by naming the student domain (domain_hint)
//     "redirect.2.0"      hands over to fs365.runi.ac.il (address in failureRedirectUrl)
//   → my.runi.ac.il login (the usual one) → form post back to Microsoft /login.srf
//     "BssoInterrupt"     again (seen live), this time re-posting the sign-in it just received
//     "KmsiInterrupt"     "stay signed in?", answered No
//   → form post to SharePoint /_forms/default.aspx, which sets the session cookies.

import { decodeEntities, parseForms, type Browser, type Page } from "./browser";
import { isReichmanHost, LoginError } from "./reichman-login";

export const STUDENT_DOMAIN = "post.runi.ac.il";
const MICROSOFT_HOST = "login.microsoftonline.com";

type Config = Record<string, unknown>;

/** The page's `$Config` object, or null if it has none. */
export function readConfig(html: string): Config | null {
  const start = html.search(/\$Config\s*=\s*\{/);
  if (start < 0) return null;
  const from = html.indexOf("{", start);
  // The object ends at a "};", but a string inside it may contain one too: take the first that parses.
  for (let end = html.indexOf("};", from); end >= 0; end = html.indexOf("};", end + 1)) {
    try {
      return JSON.parse(html.slice(from, end + 1)) as Config;
    } catch {
      /* not the end yet */
    }
  }
  return null;
}

function findString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  for (const [k, v] of Object.entries(value)) {
    if (k === key && typeof v === "string" && v) return v;
    const nested = findString(v, key);
    if (nested) return nested;
  }
  return undefined;
}

const pageId = (html: string) => html.match(/<meta\s+name=["']PageID["']\s+content=["']([^"']*)["']/i)?.[1] ?? "";

// SharePoint asks Chrome-like clients for an encrypted answer (ear_*); without these Microsoft
// answers with the ordinary code + id_token form.
function askForPlainAnswer(authorize: URL) {
  for (const name of [...authorize.searchParams.keys()]) if (/^(ear_|spa_)/.test(name)) authorize.searchParams.delete(name);
  const type = authorize.searchParams.get("response_type");
  if (type) authorize.searchParams.set("response_type", type.replace(/\s*spa_rt/, ""));
}

/**
 * If `page` is one of Microsoft's own sign-in pages, does what its script would do and returns
 * the next page. Returns null for anything else (Reichman's pages, plain hand-off forms).
 */
export async function microsoftStep(browser: Browser, page: Page, plainAnswer = false): Promise<Page | null> {
  const url = new URL(page.url);
  if (url.hostname !== MICROSOFT_HOST) return null;
  const html = page.text();
  const config = readConfig(html);
  if (!config) {
    // A plain auto-submitting form: the general code posts it. If it carries a refusal instead of
    // a sign-in, SharePoint would only start over, so say what Microsoft said.
    const answer = parseForms(html, page.url).find((f) => f.fields.error);
    if (answer) {
      const code = answer.fields.error_description?.match(/AADSTS\d+/)?.[0];
      throw new LoginError("unexpected_page", `Microsoft refused the sign-in for SharePoint (${answer.fields.error.slice(0, 60)}${code ? `, ${code}` : ""}).`, true);
    }
    return null;
  }
  const id = pageId(html);

  if (/Tfa|ProofUp|Mfa/i.test(id)) {
    throw new LoginError("mfa_required", "Microsoft asked for a second verification step, which this connector can't complete.", true);
  }

  // Only ever carry sign-in data between Microsoft's own pages.
  const microsoftUrl = (address: string) => {
    const target = new URL(address, page.url);
    if (target.protocol !== "https:" || target.hostname !== MICROSOFT_HOST) throw new LoginError("unexpected_page", `Unexpected Microsoft form address (${target.host}).`);
    return target;
  };

  const handOver = findString(config, "failureRedirectUrl");
  if (handOver) {
    const target = new URL(handOver, page.url);
    if (target.protocol !== "https:" || !isReichmanHost(target.hostname)) {
      throw new LoginError("unexpected_page", `Microsoft pointed the sign-in at ${target.host}, which isn't Reichman's.`);
    }
    return browser.request(target.toString());
  }

  if (/kmsi/i.test(id)) {
    const field = (name: string) => (typeof config[name] === "string" ? (config[name] as string) : "");
    const body = new URLSearchParams({
      LoginOptions: "3", // "No": don't stay signed in
      type: "28",
      ctx: field("sCtx"),
      hpgrequestid: field("sessionId"),
      flowToken: field("sFT"),
      canary: field("canary"),
    });
    return browser.request(microsoftUrl(field("urlPost") || "/kmsi").toString(), { method: "POST", body, referer: page.url });
  }

  if (/BssoInterrupt/i.test(id) && typeof config.urlPost === "string") {
    const target = microsoftUrl(decodeEntities(config.urlPost));
    const resend = Object.entries((config.oPostParams as Record<string, unknown> | null | undefined) ?? {});
    if (resend.length > 0) {
      const body = new URLSearchParams(resend.map(([name, value]) => [decodeEntities(name), decodeEntities(String(value ?? ""))]));
      return browser.request(target.toString(), { method: "POST", body, referer: page.url });
    }
    if (/\/oauth2\/authorize$/i.test(target.pathname)) {
      target.searchParams.set("domain_hint", STUDENT_DOMAIN);
      if (plainAnswer) askForPlainAnswer(target);
    }
    return browser.request(target.toString());
  }

  if (/\/oauth2\/authorize$/i.test(url.pathname) && !(url.searchParams.has("domain_hint") && url.searchParams.has("sso_reload"))) {
    url.searchParams.set("sso_reload", "true");
    url.searchParams.set("domain_hint", STUDENT_DOMAIN);
    if (plainAnswer) askForPlainAnswer(url);
    return browser.request(url.toString());
  }

  // Name the page, so a change on Microsoft's side can be fixed from the error alone.
  const code = typeof config.iErrorCode === "number" || typeof config.sErrorCode === "string" ? `, code ${config.sErrorCode || config.iErrorCode}` : "";
  const route = browser.trace.slice(-12).map((t) => `${t.method} ${t.host}${t.path} ${t.status}`).join(" → ");
  throw new LoginError("unexpected_page", `Microsoft showed a page the connector doesn't know ("${id || "no id"}"${code}; route: ${route}).`);
}
