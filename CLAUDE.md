# RUNI Connector

Unofficial remote MCP server (Cloudflare Worker) that lets Reichman University students query their own Moodle courses and syllabi from Claude, ChatGPT, Codex or Gemini. Owner: Yoyo (0xYoyo). See README.md for the user-facing description.

## Commands

- `npm install` — install deps (run on the machine you'll use; wrangler ships native binaries)
- `npm test` — vitest suite against a fake Reichman (test/mock-reichman.ts); no network, no real login
- `npm run typecheck` — worker types (tsconfig.json) and test/script types (tsconfig.test.json)
- `npm run dev` — local worker via wrangler
- `npm run deploy` — deploy to Cloudflare (needs `npx wrangler login` and KV ids in wrangler.jsonc)
- `npm run probe` — interactive check of the REAL Reichman login (prompts for the user's own credentials). Never run it non-interactively or with credentials passed as arguments.
- Optional e2e: `npx tsx test/run-mock.ts` + `npx wrangler dev --config wrangler.e2e.jsonc` + `npx tsx test/e2e.ts`

## Architecture

- `src/index.ts` — OAuthProvider (@cloudflare/workers-oauth-provider): `/authorize` sign-in page, `/oauth/token`, `/register`, and the stateless MCP endpoint at `/mcp`.
- `src/reichman-login.ts` + `src/browser.ts` — walks Moodle `admin/tool/mobile/launch.php` → SAML → university login form → back to Moodle, and reads the Moodle app token from the final `moodlemobile://token=` redirect.
- `src/moodle.ts` — Moodle REST client using that token (`webservice/rest/server.php`).
- `src/syllabi.ts` — during sign-in only, finds `SectionIDC` links on course pages and caches syllabus PDF text in `CACHE_KV` (shared; syllabi are course info, not personal data).
- `src/tools.ts` — the MCP tools. `src/pages.ts` — HTML pages.

## Non-negotiable rules

- The user's password must only ever exist in memory during the sign-in request. Never log it, store it in KV, put it in props/metadata, error messages, traces, analytics, or URLs. `test/flow.test.ts` asserts this; keep that test passing and extend it if you touch the login path.
- Only the Moodle token is persisted, inside OAuth `props` (encrypted by the provider). Grant `metadata` is unencrypted: keep it empty.
- The sign-in page must stay script-free and load no external resources (see `SIGN_IN_PAGE_HEADERS` in src/index.ts).
- Tools read by default. Yoyo asked (2026-10-19) for everything reachable, including submitting. Anything that changes something goes through `src/actions.ts` PendingActions: the tool returns an exact preview + a single-use 15-min code, and only `confirm_action` runs it (local versions only; the hosted Worker gets no `actions`). Never add a write path that bypasses it.
- The product is unofficial: never use Reichman logos/branding or imply affiliation.

## Local version (the one that works today)

- `local/login.ts` (`npm run login`) signs in once and saves only the Moodle token to `~/.runi-connector/session.json` (mode 600); syllabi cache in `~/.runi-connector/cache.json`.
- `local/server.ts` (`npm run mcp`) is a stdio MCP server reusing `src/tools.ts`. Never write to stdout there; it's the MCP channel.
- Hosted Worker is blocked: Reichman's Moodle sits behind Reblaze bot protection, which returns an HTTP 247 JS challenge to Cloudflare egress. Do not try to evade it (no headless-browser challenge solving, proxies or UA spoofing). Hosted access waits on official permission from Reichman IT.

## Desktop extension (.mcpb) — easiest install for non-technical users

- `extension/manifest.json` + `extension/server/entry.ts`: a Claude Desktop extension. `user_config` collects username + password (password `sensitive: true`, stored by the OS keychain, passed as env vars). The server signs in itself and auto-refreshes on token expiry (`buildServer`'s `onSessionExpired`).
- `scripts/build-extension.mjs` (`npm run build:ext`) bundles `entry.ts` + deps with esbuild into `dist/extension/server/index.js` and zips `dist/reichman-courses.mcpb`. `npm run test:ext` builds then runs `test/mcpb-bundle.test.ts`.
- Same non-negotiable rules apply: password only in memory, token only in the OS-provided secure config + the local syllabus cache. Don't log the password.
- This is the local/stdio transport, so it is NOT subject to the Reblaze block — it runs on the user's machine.

## Extra services (local versions only; src/*.ts + wired in extension/server/entry.ts)

- `src/panopto.ts` PanoptoClient: reuses the Moodle Browser (auto-auth via `?instance=MoodleProd{year}`). GetSessions JSON API + GenerateSRT.ashx transcripts. Tools: search_lectures, get_lecture_transcript. `srtToText` compacts captions to `[m:ss] text`.
- `src/michlol.ts` MichlolClient: Student Info Station (yedion.runi.ac.il), same SSO via the Moodle Browser. fireflyweb.aspx POSTs: MenuCall to open a page, StudentQueryExecution to run a query. Tool: get_official_grades. MENU map holds the menu-item ids.
- `src/piazza.ts` PiazzaClient: SEPARATE login (saved via the sign-in page's optional step 2). Form login + JSON-RPC (see below). Tools: piazza_list_classes/search/read_post.
- Hosts are overridable by env (PANOPTO_HOST, MICHLOL_HOST, PIAZZA_HOST, SYLLABUS_URL, RUNI_REGISTRY) for tests only; defaults are the real hosts.
- Panopto/Michlol/Piazza tools are registered only when buildServer gets their BuildOptions providers, so the hosted Worker never exposes them.

## Sign-in, credential store, updates (v1.0, extension/server/)

- `credentials.ts`: OS secure store — macOS Keychain (`security -i`, value via stdin), Windows DPAPI (PowerShell), else 0600 file. Hex-encoded JSON. Env overrides for tests: RUNI_DATA_DIR, RUNI_CREDENTIALS_BACKEND=file.
- `setup-page.ts` + `setup-server.ts`: the connector's own two-step sign-in page on 127.0.0.1, nonce-protected (page needs ?k=nonce; POSTs need X-Setup-Nonce). Verifies each login against the real service before saving. CSP loads nothing external. Opened on first run and via the `connect_account` tool.
- `entry.ts`: starts the MCP server immediately (no sign-in at startup); opens the sign-in page once if no login is saved. Tools connect on demand (buildServer gets null props + `ensureConnected`). `connect_account` returns the page link for Claude to show. `forget_my_data` clears store + cache.
- NO AUTOMATIC UPDATES (owner's decision 2026-10-19, v1.7.0): the auto-updater (v1.5–1.6.11: launcher + worker threads downloading npm `latest`) was removed because it let any release run code on every install. Updates are manual: double-click the new .mcpb, or re-run the install command. Do not re-add self-updating. The npm package has NO runtime dependencies (all in devDependencies; the bundle is self-contained) and ships only the bundle, manifest, icon, README, LICENSE, so `npx` installs nothing else (Socket's dependency alerts came from the unused deps). `updates.ts` now only has `runningVersion` and `removeOldDownloads` (deletes old `<dataDir>/app/server-*` downloads at startup, keeps the install copy `runi-connector.js`). test/no-updates.test.ts asserts the bundle has no npm-registry address or updater markers. History worth keeping: Claude Desktop's built-in Node.js is Electron, so child processes of `process.execPath` start the app, not Node.
- `setup-server.ts`: fixed port 51547 (RUNI_SETUP_PORT, tests use 0) + key shared via `<dataDir>/setup-key`, so the several processes Claude Desktop starts serve one page; `openOnce` debounces auto-open (5 min). Stable origin also lets password managers save the login.
- The password is never sent twice in one sign-in (a password form shown again stops the sign-in; it's only a wrong password with Reichman's error text). Michlol (yedion) and Panopto each go through the My RUNI F5 gateway again: both use `navigateThroughLogin` with the saved creds, and the password is only typed into *.runi.ac.il pages (`isReichmanHost`). Piazza: form login at /account/login → POST /class (csrf_token), API at /logic/api?method=X with CSRF-Token header from /main/csrf_token.
- npm bin `reichman-courses-connector` → `dist/extension/server/index.js` (shebang added by build). ChatGPT/Codex install: `npx -y reichman-courses-connector@latest install` (extension/server/install.ts) copies the bundle to `<dataDir>/app/runi-connector.js` and writes `[mcp_servers.reichman]` to `~/.codex/config.toml` (CODEX_HOME) with absolute node + script paths (GUI apps often lack nvm's PATH); It also runs `claude mcp add --transport stdio --scope user reichman -- <node> <script>` if the `claude` CLI exists (RUNI_CLAUDE_BIN for tests). `uninstall` removes both. Users paste one line into a Codex / Claude Code chat. Claude Code: `claude mcp add ... -- npx -y reichman-courses-connector@latest`. Package name: reichman-courses-connector.
- Release: `.github/workflows/release.yml` runs on every push to main; if package.json's version isn't on npm yet it tests, builds, creates GitHub Release v<version> with the .mcpb, and `npm publish`es via npm trusted publishing (OIDC, no token; configured on npmjs.com for workflow release.yml). Bump package.json + manifest.json versions together.
- Lifecycle (tests in test/lifecycle.test.ts): startup answers MCP immediately and does NOT sign in; the first tool that needs Reichman signs in (single-flight `connectReichman`, and across processes `withSignInLock` on `<dataDir>/signin.lock`, because Claude Desktop runs several copies and overlapping sign-ins make the F5 gateway reload its login page). A reappearing login form counts as a wrong password only if it carries Reichman's error text (`WRONG_DETAILS`). A bad_credentials result sets `reichmanRejected`/`piazzaRejected` in the credential store: the saved password is never retried until the user saves a new one on the page (lockout protection); tools then return a NotConnectedError whose message carries the sign-in link. Panopto/Michlol LoginErrors go through the same handler. `RUNI_NO_BROWSER=1` stops tests opening a browser.
- Live facts (checked in the user's Chrome 2026-10-16): Panopto sign-in starts at `Login.aspx?instance=IDCPROD&AllowBounce=true` (provider "RUNI Account"; MoodleProd{year} only works when launched from Moodle; without AllowBounce a signed-out client gets a 200 ASP.NET page whose script bounces on) → my.runi F5 SAML → back. ASP.NET hidden page-state forms are never treated as auto-post steps. My RUNI's F5 gateway ties a session to the service it was opened for ("access not found" at F5Networks-SSO-Req when reused, seen live 2026-10-19), and "RUNI Account" (IDCPROD) signs a student in but is then refused with "BIG-IP ACL denied" (route seen live 2026-10-19; likely staff-only). So Panopto signs in through Moodle's session with provider MoodleProd{year} (Panopto → moodle blocks/panopto SSO → back), with IDCPROD via the Student Info Station's gateway session only as a fallback (`PanoptoRoute[]` in src/panopto.ts, wired in entry.ts `clientsFor`). Michlol keeps its own gateway Browser and clears the jar + retries once on an unexpected_page. Sign-in failure messages end with `[connector vX]`. `connect_account` output includes the running version. Michlol query screens: grades menu 13 and timetable 16 submit `PRGNAME=StudentQueryExecution, ARGUMENTS=TZ,Token,QueryCode,R1C1,R1C2`; exams menu 6 submits `PRGNAME=HADPASAT_TOCHNIT_BEHINOT, ARGUMENTS=TZ,Token,R1C1,R1C2,R1C3` (R1C3 = Terms). Use the page's selected year/semester as defaults. Results are `.MasterTable .Table > .row > .col` grids; grade cards `.Box_ph` with `.InRange` [course, credits/מועד, component]. Strip the ID number (מ.ז) from anything returned.
- Security (audit 2026-10-16, tests in test/security.test.ts): the password is typed only into *.runi.ac.il pages over HTTPS via POST (`safeToTypePassword`); Browser refuses to resend a form body on a 307/308 to another origin or non-HTTPS; Referer never carries a query string; the Piazza password only goes to piazza.com. All env overrides (hosts, registry, MOODLE_BASE, loopback logins) work only with `RUNI_TEST_MODE=1` (src/test-mode.ts; vitest sets it). Setup server: requests must have `Host: 127.0.0.1:<port>` (anti DNS rebinding); `/__runi` is HMAC challenge-response with the private setup-key, so a port squatter is never trusted; key rotates on forget_my_data. Wrong password is recognised only by Reichman's real message (`WRONG_DETAILS`, live page auth.runi.ac.il/vdesk/hangup.php3), never by a generic dead end. Workflow actions are pinned to SHAs. Residual: anyone who can publish the npm package (maintainer 2FA, or this repo's release workflow) can ship code to all installs; the keychain item is readable by processes running as the same user.
- Anthropic's directory won't take this: policy 3.F requires owning/controlling every endpoint the software connects to (Reichman's sites). Self-update via npm is the update path.
- Expired Moodle web session (live 2026-10-19): the stale My RUNI gateway session answers "access not found" (404 at my.runi.ac.il/F5Networks-SSO-Req) instead of a login page. entry.ts `withMoodleWeb` signs in from scratch once and retries (read_moodle_page, attendance, LTI); Panopto's first route does the same via `before(true)`. Page checks reject the gateway error page (`isGatewayError`). Mock: `expireWebSessions()`.
- Downloads never overwrite: a changed file is saved as "name (updated).ext" (Yoyo lost an annotated? copy of a lecture PDF to an overwrite on 2026-10-19). Moodle "page" activities (index.html) are skipped.
- Google Drive slides: some courses (Digital Systems) link slides on Drive from section text instead of uploading them. download_course_files also saves `drive.google.com` links found in section summaries/module descriptions (`driveLinks` in tools.ts) via entry.ts `fetchPublicFile` (drive.usercontent.google.com direct download; an HTML reply = not public, reported). DRIVE_HOST test override.
- Assignment attachments (bug 2026-10-24, Finance "מטלה 1"): files attached to an assignment's description come from `mod_assign_get_assignments` `introattachments`, not core_course_get_contents. get_course_contents lists them under the assignment; download_course_files matches files by file name, activity title, or exact URL (with/without /webservice, ignoring ?query), and downloads any Moodle pluginfile URL given directly.
- `download_course_files` (local only, `BuildOptions.saveFile` → entry.ts `saveCourseFile`): saves original Moodle files under the user's home folder only (relative paths are relative to home; `~` expanded; realpath checked so symlinks can't escape); default `~/Downloads/Reichman/<course>`; same-size files skipped; max 80 per call. Writes to the user's disk, never to Moodle. Server instructions tell the model to use the connector instead of browsing Reichman sites.
- Michlol: grades/weeklySchedule/examSchedule via `runQuery` (see live facts above). contactAdminForm exists but NO send tool yet — a real write to student admin needs careful live verification before enabling; gate it behind confirm-before-send when added.

## More Moodle (v1.6, src/moodle-extras.ts, tests in test/features.test.ts)

- Read: get_forum_discussions, read_forum_discussion, get_assignment_feedback (mod_assign_get_submission_status), get_quiz_results, whats_new (core_course_get_updates_since), get_zoom_links. Local only: get_attendance + read_moodle_page (Moodle web session via `navigateThroughLogin`, Moodle origin only, `moodlePageText`).
- Write (preview → confirm_action): submit_assignment (webservice/upload.php draft → mod_assign_save_submission → mod_assign_submit_for_grading; files only from inside home, ≤100 MB), post_to_forum (mod_forum_add_discussion / add_discussion_post; not into news forums).
- LTI: Panopto and Zoom are Moodle "external tool" activities ("Panopto 2027", "Zoom 2027"). entry.ts `launchLti(cmid)` opens `mod/lti/launch.php?id=` with the Moodle web session and follows the LTI 1.3 hand-off forms (`isHandOffPage`). Panopto's first route launches every course's Panopto activity (`PanoptoRoute.launchUrls`); MoodleProd/IDCPROD are fallbacks. Panopto via the activity verified live 2026-10-19. Zoom's activity is a JS app (applications.zoom.us/lti/rich); src/zoom.ts reads its API (found in its public main.js): GET /api/v1/lti/rich/meeting/{upComing|history}/COURSE/all?page=1&total=0&lti_scid=<window.appConf.page.scid>, XSRF-TOKEN cookie echoed as X-XSRF-TOKEN. Reply shape parsed generically (first array; topic/startTime/meetingNumber/joinUrl); an unknown shape is reported as field names only.
- Not done yet: .ics export, more Student Info Station pages (finances 11, documents 7, messages 18, inquiry tracking 48; PRGNAMEs need live discovery), message to student admin.

## CS students' library on SharePoint (v1.8, src/sharepoint.ts, src/microsoft-login.ts, src/library-tools.ts)

- Tools (local only, read-only on SharePoint): browse_library, search_library, read_library_file, download_library_files.
- The whole library (~10,700 items) is listed via `GetList(...)/items` paging (5,000 per page, `odata.nextLink`) and cached 30 min in memory; browse/search work on that list, and it's checked against SharePoint's `ItemCount`. Never answer from a capped search: completeness is the point.
- Sign-in has its own Browser. Route: SharePoint → login.microsoftonline.com authorize → fs365.runi.ac.il → my.runi login → `wresult` form → login.srf → BssoInterrupt again (re-post its `oPostParams`; seen live 2026-12-26) → (KMSI) → `_forms/default.aspx` (FedAuth cookie). Microsoft's pages move on by script, so `microsoftStep` reads their `$Config`: `domain_hint=post.runi.ac.il` skips the account picker, `failureRedirectUrl` is followed only to HTTPS *.runi.ac.il.
- SharePoint follows each sign-in cookie with a clearing of its `Partitioned` twin; CookieJar must keep the two apart or the sign-in is refused ("turned down", live 2026-12-26).
- download_library_files stops after 40 s per call (the host allows ~60 s) and says how many are left.
- `src/file-text.ts` reads Office/zip/notebook files for Moodle and the library; .doc/.ppt via extension/server/legacy-office.ts. Not readable: .xls, .rar, scans (reported).

## Network calls (src/steady-fetch.ts)

- Every request goes through `steadyFetch` (time limit, one retry after a dropped connection). Only GETs and Moodle `_get_` functions may be repeated; never passwords, submissions, posts or uploads. Don't call `fetch` directly for a remote service.

## Installing in other apps (v1.8.4, extension/server/install.ts)

- Main path (owner's choice): the user gives an AI the repo link; it follows INSTALL-WITH-AI.md and runs install.sh / install.ps1 from `main`, which download Node.js into `<dataDir>/node` if it's missing, then run the npm install command. `.github/workflows/installer.yml` runs both scripts on real macOS and Windows with no Node.js (`RUNI_PACKAGE` = the package built from that commit).
- Tested live on the owner's Mac 2026-12-26: ChatGPT **Work** runs commands on the Mac, installed 1.8.6 from the one message in 48 s, and used it in a new chat without a restart (free plan). ChatGPT's **Chat** tab can't run commands or see local MCP servers. A regular **Claude** chat's shell is a Linux VM and the Claude app's settings folder can't be connected, so there the .mcpb is the way.
- INSTALL-WITH-AI.md must let the AI try first and never say in advance that an app can't (owner, 2026-12-26). The ChatGPT Chat-tab install test above was made with a guide that already pointed to Codex, so it isn't conclusive; the check that Chat didn't see the installed connector is.
- ChatGPT Chat not seeing local MCP tools is an open OpenAI bug (openai/codex#38162, reported with other local servers too, no confirmed workaround, checked 2026-12-26), not our config. A fresh Claude chat really tried on 2026-12-26 (after the guide stopped pre-judging) and was blocked: Linux shell, no typing in Terminal, settings folder off-limits. ChatGPT Work installed into the Claude app with no file or warning.
- Claude's own route is the **Code** tab (Local session, runs on the computer, paid plans; code.claude.com/docs/en/desktop-quickstart): it installs into the Claude app without ChatGPT. Never send people to one company's app to install in the other's. Local Code sessions also load `claude_desktop_config.json`, so `claude` covers both.
- openai/codex takes no outside pull requests and the ChatGPT desktop app is closed source, so #38162 can't be fixed by us.
- `install`/`uninstall` take app names (claude, chatgpt, claude-code; none = all). Owner wants the user to choose, so the guide always names the app.
- Native ChatGPT chats take remote servers only: custom MCP server by URL or OpenAI's Secure MCP Tunnel (needs a Platform key and a tunnel per person; plan rules unclear for Free/Plus). A hosted server needs Reichman IT's permission.
- Owner's goal: ONE install path for everyone; don't add options to the README.
- `install` also registers the Claude desktop app in `claude_desktop_config.json` (macOS `~/Library/Application Support/Claude`; Windows `%LOCALAPPDATA%\Claude-Data`, else `%APPDATA%\Claude`). Skipped if the .mcpb is installed (tools would appear twice); an unreadable config is never rewritten.
- Plugins: a plugin's local server doesn't load in regular Claude chats (claude.com/docs/plugins/platform-support), so there is no plugin.
- Gemini for Mac runs local MCP servers inside its sandbox (third-party reports: no securityd/Keychain, exec errors), so the stdio registration used elsewhere isn't expected to work; not added until tested live.

## Notes

- `MOODLE_BASE` is per academic year (`https://moodle.runi.ac.il/2027`); update every October.
- Real login verified 2026-10-14: Moodle launch.php → auth.runi.ac.il SAML IdP → my.runi.ac.il F5 my.policy login → back; no 2FA. Token lifetime not yet measured.
- Commit as `0xYoyo <113042560+0xYoyo@users.noreply.github.com>`; GitHub rejects pushes that expose the private email.
