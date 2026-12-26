// Tools for the computer-science students' library on SharePoint (see sharepoint.ts). They only
// read from SharePoint; download_library_files writes to the student's own computer.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_TEXT_CHARS } from "./documents";
import { fileToText, textPart, type LegacyReader } from "./file-text";
import { findFiles, matchFolders, type LibraryFile, type LibraryIndex } from "./sharepoint";

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

export interface LibraryLike {
  list(refresh?: boolean): Promise<LibraryIndex>;
  download(path: string): Promise<{ bytes: ArrayBuffer; contentType: string }>;
  webLink(path: string): string;
}

export interface LibraryContext {
  safe: <A>(handler: (args: A) => Promise<ToolResult>, needsMoodle?: boolean) => (args: A) => Promise<ToolResult>;
  text: (value: string) => ToolResult;
  failure: (value: string) => ToolResult;
  library: LibraryLike;
  legacyOffice?: LegacyReader;
  saveFile?: (folder: string | undefined, courseName: string, filename: string, bytes: ArrayBuffer) => Promise<string | null>;
  /** True if this file (same name and size) is already saved in that folder. */
  hasFile?: (folder: string, filename: string, size: number) => boolean;
}

// Claude Desktop gives a tool call about 60 seconds, so a big download stops early and is continued.
const DOWNLOAD_BUDGET_MS = 40_000;
const DOWNLOADS_AT_ONCE = 4;

const readOnly = { readOnlyHint: true, openWorldHint: false };
const refreshArg = z.boolean().optional().describe("List SharePoint again now instead of using the list from the last 30 minutes");
const offsetArg = z.number().int().min(0).optional().describe("Character to start from; use the offset a previous part returned");

const kb = (size: number) => (size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`);
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const nameOf = (path: string) => path.split("/").pop() ?? path;

// Files grouped under their folder, so long folder paths aren't repeated on every line.
function grouped(files: LibraryFile[]): string {
  const byFolder = new Map<string, LibraryFile[]>();
  for (const f of files) byFolder.set(folderOf(f.path), [...(byFolder.get(folderOf(f.path)) ?? []), f]);
  return [...byFolder].map(([folder, list]) => `## ${folder || "(top level)"}\n${list.map((f) => `- ${nameOf(f.path)} (${kb(f.size)})`).join("\n")}`).join("\n\n");
}

// Says so if SharePoint's own count differs from what was listed; never claims a partial list is full.
const completeness = (index: LibraryIndex) =>
  index.listed === index.reported
    ? `Library fully listed: ${index.files.length.toLocaleString("en-US")} files.`
    : `Note: SharePoint reports ${index.reported.toLocaleString("en-US")} items but returned ${index.listed.toLocaleString("en-US")}, so some may be hidden or missing here.`;

export function registerLibraryTools(server: McpServer, ctx: LibraryContext) {
  const { safe, text, failure, library } = ctx;
  const under = (index: LibraryIndex, folders: string[]) => index.files.filter((f) => folders.some((d) => f.path.startsWith(`${d}/`)));
  const noFolder = (folder: string) => failure(`No folder matching "${folder}" in the students' library. Use browse_library without a folder to see what there is.`);

  server.registerTool(
    "browse_library",
    {
      title: "Browse the CS students' library (SharePoint)",
      description:
        "The computer-science students' library on SharePoint: past exams, solutions, summaries and homework for every CS course, collected by students. With a folder (a path, or just a course name like 'Intro To Probability'), lists EVERY file under it, subfolders included. Without one, shows the years, semesters and courses. Folder layouts differ per course: to collect all past exams of a course, list the whole course and pick them from the names, rather than relying on a search.",
      inputSchema: {
        folder: z.string().optional().describe("Folder path or course name, e.g. 'Year B/Semester A/Algorithms' or 'Intro To Probability'"),
        offset: offsetArg,
        refresh: refreshArg,
      },
      annotations: readOnly,
    },
    safe(async ({ folder, offset, refresh }: { folder?: string; offset?: number; refresh?: boolean }) => {
      const index = await library.list(refresh);
      if (!folder?.trim()) {
        const lines = index.folders
          .filter((f) => f.split("/").length <= 3)
          .map((f) => `${"  ".repeat(f.split("/").length - 1)}- ${nameOf(f)} (${under(index, [f]).length} files)`);
        const loose = index.files.filter((f) => !f.path.includes("/")).map((f) => `- ${f.path} (${kb(f.size)})`);
        return text(textPart(`${completeness(index)}\n${[...lines, ...loose].join("\n")}`, offset, MAX_TEXT_CHARS));
      }
      const folders = matchFolders(index.folders, folder);
      if (folders.length === 0) return noFolder(folder);
      const files = under(index, folders);
      const head = `${files.length} files under ${folders.map((f) => `"${f}"`).join(" and ")}. ${completeness(index)}`;
      return text(textPart(`${head}\n\n${grouped(files)}`, offset, MAX_TEXT_CHARS));
    }, false),
  );

  server.registerTool(
    "search_library",
    {
      title: "Search the CS students' library (SharePoint)",
      description:
        "Finds files in the CS students' library whose path or name has all the given words, e.g. 'probability exam 2024 solution'. English and Hebrew names for exams, solutions, homework and summaries count as the same word. Returns every match. A file with an unusual name can be missed: use browse_library on the course when everything is needed.",
      inputSchema: { query: z.string().min(2), folder: z.string().optional().describe("Only inside this folder or course"), offset: offsetArg, refresh: refreshArg },
      annotations: readOnly,
    },
    safe(async ({ query, folder, offset, refresh }: { query: string; folder?: string; offset?: number; refresh?: boolean }) => {
      const index = await library.list(refresh);
      const folders = folder?.trim() ? matchFolders(index.folders, folder) : null;
      if (folders?.length === 0) return noFolder(folder!);
      const hits = findFiles(folders ? under(index, folders) : index.files, query);
      if (hits.length === 0) return text(`No file in the library has all the words "${query}". ${completeness(index)}`);
      return text(textPart(`${hits.length} files match "${query}" (all of them are listed). ${completeness(index)}\n\n${grouped(hits)}`, offset, MAX_TEXT_CHARS));
    }, false),
  );

  // A file by exact path, or by a name that only one file has.
  function pick(index: LibraryIndex, asked: string): LibraryFile | string {
    const q = asked.trim().replace(/^\/+/, "").toLowerCase();
    const matches = [
      index.files.filter((f) => f.path.toLowerCase() === q),
      index.files.filter((f) => f.path.toLowerCase().endsWith(`/${q}`)),
      index.files.filter((f) => f.path.toLowerCase().includes(q)),
    ].find((m) => m.length > 0);
    if (!matches) return `No file "${asked}" in the library.`;
    if (matches.length === 1) return matches[0];
    return `"${asked}" matches ${matches.length} files. Give the full path:\n${matches.slice(0, 30).map((f) => `- ${f.path}`).join("\n")}`;
  }

  server.registerTool(
    "read_library_file",
    {
      title: "Read a file from the CS students' library",
      description:
        "Reads the text of a file in the CS students' library (PDF, Word, PowerPoint, Excel, code, zip…). Give its path from browse_library or search_library. Long files come in parts: keep calling with the returned offset until the last part. Scanned or handwritten files have little text; the answer says so, and then download_library_files gets the original.",
      inputSchema: { path: z.string().describe("Folder and file name, as listed"), offset: offsetArg },
      annotations: readOnly,
    },
    safe(async ({ path, offset }: { path: string; offset?: number }) => {
      const file = pick(await library.list(), path);
      if (typeof file === "string") return failure(file);
      const { bytes, contentType } = await library.download(file.path);
      const link = library.webLink(file.path);
      const read = await fileToText(bytes, contentType, nameOf(file.path), ctx.legacyOffice);
      if (!read) return text(`${file.path} (${kb(file.size)}) has no text that can be read. Save it with download_library_files, or open it: ${link}`);
      return text(`${file.path} (${read.note})\n${link}\n\n${textPart(read.text, offset, MAX_TEXT_CHARS)}`);
    }, false),
  );

  if (!ctx.saveFile) return;
  const saveFile = ctx.saveFile;
  server.registerTool(
    "download_library_files",
    {
      title: "Save files from the CS students' library to the computer",
      description:
        "Downloads originals from the CS students' library into a folder on the student's computer, keeping the library's subfolders. Give `files` (paths as listed) and/or a `folder` to save everything under it, optionally narrowed with `query` (e.g. 'exam'). Never overwrites: files already saved are skipped. A large set takes several calls: when the result says some are left, call again with the same arguments until none are.",
      inputSchema: {
        files: z.array(z.string()).optional().describe("Paths as listed by browse_library or search_library"),
        folder: z.string().optional().describe("Library folder or course name: saves everything under it"),
        query: z.string().optional().describe("With `folder`: only files matching these words, like search_library"),
        save_to: z.string().optional().describe("Where to save, inside the home folder. Default: ~/Downloads/Reichman/Library"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    safe(async ({ files, folder, query, save_to }: { files?: string[]; folder?: string; query?: string; save_to?: string }) => {
      if (!files?.length && !folder?.trim()) return failure("Give `files` or a `folder` to download.");
      const index = await library.list();
      const wanted = new Map<string, LibraryFile>();
      const problems: string[] = [];
      for (const asked of files ?? []) {
        const file = pick(index, asked);
        if (typeof file === "string") problems.push(file);
        else wanted.set(file.path, file);
      }
      if (folder?.trim()) {
        const folders = matchFolders(index.folders, folder);
        if (folders.length === 0) return noFolder(folder);
        const inside = under(index, folders);
        for (const f of query?.trim() ? findFiles(inside, query) : inside) wanted.set(f.path, f);
      }

      const base = (save_to?.trim() || "~/Downloads/Reichman/Library").replace(/[\/\\]+$/, "");
      // Library folder names become folders on the computer: no characters a disk can't take, no "..".
      const target = (f: LibraryFile) => [base, ...folderOf(f.path).split("/").filter(Boolean).map((p) => p.replace(/[\\:*?"<>|\x00-\x1f]/g, "-").replace(/^\.+/, "").trim() || "folder")].join("/");
      const queue = [...wanted.values()];
      const todo = queue.filter((f) => !ctx.hasFile?.(target(f), nameOf(f.path), f.size));
      const already = queue.length - todo.length;
      const deadline = Date.now() + DOWNLOAD_BUDGET_MS;
      let saved = 0;
      let same = 0;
      let next = 0;
      let blocked = false;
      const folders = new Set<string>();
      await Promise.all(
        Array.from({ length: DOWNLOADS_AT_ONCE }, async () => {
          while (next < todo.length && Date.now() < deadline && !blocked) {
            const f = todo[next++];
            try {
              const { bytes } = await library.download(f.path);
              if (await saveFile(target(f), "Library", nameOf(f.path), bytes)) saved++;
              else same++;
              folders.add(target(f));
            } catch (error) {
              const message = (error as Error).message;
              problems.push(`${f.path}: ${message}`);
              if (/not allowed|can only save|slow down/i.test(message)) blocked = true; // the rest would fail too
            }
          }
        }),
      );
      const left = todo.length - next;
      return text(
        [
          `Saved ${saved} of ${queue.length} files under ${base}.${already + same ? ` ${already + same} were already there.` : ""}`,
          left ? `${left} files are LEFT${blocked ? "" : " (out of time for one call). Call again with the same arguments to continue"}.` : "Nothing left to download.",
          folders.size ? `Folders:\n${[...folders].sort().map((d) => `- ${d}`).join("\n")}` : "",
          problems.length ? `Problems:\n${problems.map((p) => `- ${p}`).join("\n")}` : "",
        ].filter(Boolean).join("\n\n"),
      );
    }, false),
  );
}
