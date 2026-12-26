// Turns a downloaded file into text: PDF, Word, PowerPoint, Excel, OpenDocument, notebooks, zip
// archives and plain text/code. Used for Moodle files and the SharePoint library alike.

import { strFromU8, unzipSync } from "fflate";
import { isPdf, isTextLike, pdfToText, tidy } from "./documents";

export type LegacyReader = (bytes: ArrayBuffer, extension: "doc" | "ppt") => Promise<string>;
export interface FileText {
  text: string;
  note: string; // e.g. "4 pages", or a warning that something can't be shown as text
}

const MAX_UNZIPPED = 80 * 1024 * 1024;
const extensionOf = (name: string) => name.toLowerCase().match(/\.([a-z0-9]{1,6})$/)?.[1] ?? "";

const decode = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const attribute = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`));
  return m ? decode(m[1]) : undefined;
};

type Zip = Record<string, Uint8Array>;
function unzip(bytes: ArrayBuffer, wanted: (name: string) => boolean): Zip {
  let total = 0;
  return unzipSync(new Uint8Array(bytes), {
    filter: (f) => {
      if (f.name.endsWith("/") || !wanted(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNZIPPED) throw new Error("the file is too large to read once unpacked");
      return true;
    },
  });
}
const part = (zip: Zip, name: string) => (zip[name] ? strFromU8(zip[name]) : "");
const numbered = (zip: Zip, pattern: RegExp) =>
  Object.keys(zip)
    .filter((n) => pattern.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1]));

// What to write when a tag opens or closes. Equations (m:*) become plain math: (a)/(b), x^(2).
const OPEN: Record<string, string> = {
  "w:tab": "\t", "w:br": "\n", "w:cr": "\n", "a:br": "\n", "w:noBreakHyphen": "-",
  "m:f": "(", "m:sup": "^(", "m:sub": "_(", "m:rad": "√(", "m:d": "(",
  "text:tab": "\t", "text:line-break": "\n", "text:s": " ",
};
const CLOSE: Record<string, string> = {
  "w:p": "\n", "a:p": "\n", "text:p": "\n", "text:h": "\n", "w:tc": " | ", "a:tc": " | ", "table:table-cell": " | ", "w:tr": "\n", "a:tr": "\n", "table:table-row": "\n",
  "m:num": ")/(", "m:f": ")", "m:sup": ")", "m:sub": ")", "m:rad": ")", "m:d": ")",
};
const TEXT_TAGS = new Set(["w:t", "m:t", "a:t"]);

/** Text of an Office XML part, in reading order. `all` = every text node counts (OpenDocument). */
function xmlText(xml: string, all = false): string {
  const body = xml
    .replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, "") // a second copy of text boxes for old Word
    .replace(/<w:p\b[^>]*\/>/g, "\n");
  let out = "";
  let inText = false;
  let cells = 0; // paragraphs inside a table cell stay on the row's line
  for (const m of body.matchAll(/<(\/?)([\w:-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g)) {
    const [, closing, tag, attrs, selfClosing, text] = m;
    if (text !== undefined) {
      if (inText || all) out += decode(text);
      continue;
    }
    if (TEXT_TAGS.has(tag)) inText = !closing && !selfClosing;
    if (/^(w|a):tc$|^table:table-cell$/.test(tag) && !selfClosing) cells += closing ? -1 : 1;
    if (tag === "m:chr" && !closing) out += attribute(` ${attrs}`, "m:val") ?? "";
    if (closing) out += cells > 0 && /:(p|h)$/.test(tag) ? " " : (CLOSE[tag] ?? "");
    else out += OPEN[tag] ?? "";
  }
  return out;
}

const clean = (s: string) => s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

function docx(bytes: ArrayBuffer): FileText {
  const zip = unzip(bytes, (n) => /^word\/(document|footnotes|endnotes)\.xml$|^word\/media\//.test(n));
  const images = Object.keys(zip).filter((n) => n.startsWith("word/media/")).length;
  const text = ["document", "footnotes", "endnotes"].map((n) => clean(xmlText(part(zip, `word/${n}.xml`)))).filter(Boolean).join("\n\n");
  return { text, note: images ? `Word document; WARNING: it also has ${images} picture(s) (sometimes equations), which can't be shown as text. Download the file to see them` : "Word document" };
}

function pptx(bytes: ArrayBuffer): FileText {
  const zip = unzip(bytes, (n) => /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/.test(n));
  // Slides are shown in the presentation's order, which isn't always the file numbers' order.
  const targets = new Map([...part(zip, "ppt/_rels/presentation.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attribute(m[0], "Id"), attribute(m[0], "Target")]));
  const ordered = [...part(zip, "ppt/presentation.xml").matchAll(/<p:sldId\b[^>]*>/g)]
    .map((m) => targets.get(attribute(m[0], "r:id")))
    .filter((t): t is string => Boolean(t))
    .map((t) => (t.startsWith("/") ? t.slice(1) : `ppt/${t}`))
    .filter((n) => zip[n]);
  const slides = ordered.length ? ordered : numbered(zip, /^ppt\/slides\/slide\d+\.xml$/);
  const text = slides.map((name, i) => {
    const rels = part(zip, name.replace("slides/", "slides/_rels/") + ".rels");
    const notesFile = rels.match(/notesSlides\/notesSlide\d+\.xml/)?.[0];
    const notes = notesFile ? clean(xmlText(part(zip, `ppt/${notesFile}`)).replace(/^\s*\d+\s*$/gm, "")) : "";
    return `--- Slide ${i + 1} ---\n${clean(xmlText(part(zip, name))) || "(no text; probably a picture)"}${notes ? `\n[Notes] ${notes}` : ""}`;
  });
  return { text: text.join("\n\n"), note: `PowerPoint, ${slides.length} slides` };
}

function xlsx(bytes: ArrayBuffer): FileText {
  const zip = unzip(bytes, (n) => /^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+\.xml)$/.test(n));
  const textOf = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join("");
  const shared = [...part(zip, "xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const targets = new Map([...part(zip, "xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attribute(m[0], "Id"), attribute(m[0], "Target")]));
  const sheets = [...part(zip, "xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const target = targets.get(attribute(m[0], "r:id")) ?? "";
    return { name: attribute(m[0], "name") ?? "", file: target.startsWith("/") ? target.slice(1) : `xl/${target}` };
  });
  const text = sheets.map(({ name, file }) => {
    const rows = [...part(zip, file).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
      [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
        .map(([, attrs, inner = ""]) => {
          const raw = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? "";
          const type = attribute(` ${attrs}`, "t");
          const value = type === "s" ? (shared[Number(raw)] ?? "") : type === "inlineStr" ? textOf(inner) : type === "b" ? (raw === "1" ? "TRUE" : "FALSE") : decode(raw);
          const formula = inner.match(/<f\b[^>]*>([\s\S]+?)<\/f>/)?.[1];
          return value || formula ? `${attribute(` ${attrs}`, "r") ?? ""}: ${value}${formula ? ` {=${decode(formula)}}` : ""}` : "";
        })
        .filter(Boolean)
        .join(" | "),
    );
    return `--- Sheet "${name}" ---\n${rows.filter(Boolean).join("\n") || "(empty)"}`;
  });
  return { text: text.join("\n\n"), note: `Excel workbook, ${sheets.length} sheet(s); formulas are in {braces}` };
}

function openDocument(bytes: ArrayBuffer): FileText {
  const xml = part(unzip(bytes, (n) => n === "content.xml"), "content.xml");
  return { text: clean(xmlText(xml.match(/<office:body>([\s\S]*)<\/office:body>/)?.[1] ?? xml, true)), note: "OpenDocument file" };
}

function notebook(bytes: ArrayBuffer): FileText {
  type Cell = { cell_type: string; source: string | string[]; outputs?: Array<{ text?: string | string[]; data?: Record<string, string | string[]> }> };
  const joined = (s?: string | string[]) => (Array.isArray(s) ? s.join("") : (s ?? ""));
  const { cells = [] } = JSON.parse(new TextDecoder().decode(bytes)) as { cells?: Cell[] };
  const text = cells.map((c, i) => {
    const output = (c.outputs ?? []).map((o) => joined(o.text ?? o.data?.["text/plain"])).filter(Boolean).join("\n");
    return `--- Cell ${i + 1} (${c.cell_type}) ---\n${joined(c.source)}${output ? `\n[Output]\n${output}` : ""}`;
  });
  return { text: text.join("\n\n"), note: `Jupyter notebook, ${cells.length} cells` };
}

const looksLikeText = (bytes: ArrayBuffer) => {
  const head = new Uint8Array(bytes.slice(0, 4096));
  if (head.length === 0 || head.includes(0)) return false;
  // A cut-off character at the end of the sample is fine (stream: true).
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
};

/** The file's text, or null if this kind of file has none that can be read (pictures, video, …). */
export async function fileToText(bytes: ArrayBuffer, contentType: string, filename: string, legacy?: LegacyReader, insideZip = false): Promise<FileText | null> {
  const ext = extensionOf(filename);
  if (isPdf(bytes, contentType)) {
    const { text, pages } = await pdfToText(bytes);
    // Scans and handwriting are pictures of pages: there's (almost) no text in them.
    const scanned = text.replace(/\s/g, "").length < 40 * pages;
    return {
      text,
      note: `${pages} pages${scanned ? "; WARNING: most of it is scanned or handwritten, so little or no text could be read. Download the file and look at its pages as images" : ""}`,
    };
  }
  switch (ext) {
    case "docx": case "docm": case "dotx": return docx(bytes);
    case "pptx": case "pptm": case "ppsx": return pptx(bytes);
    case "xlsx": case "xlsm": return xlsx(bytes);
    case "odt": case "odp": case "ods": return openDocument(bytes);
    case "ipynb": return notebook(bytes);
    case "doc": case "ppt":
      // Some ".doc" files are really newer Word files or web pages under an old name.
      if (new Uint8Array(bytes)[0] === 0x50) return ext === "doc" ? docx(bytes) : pptx(bytes);
      return legacy && new Uint8Array(bytes)[0] === 0xd0 ? { text: clean(await legacy(bytes, ext)), note: `old-format ${ext === "doc" ? "Word" : "PowerPoint"} file` } : null;
    case "zip": case "jar": {
      if (insideZip) return null;
      const zip = unzip(bytes, (n) => !/(^|\/)(__MACOSX|\.DS_Store|\.git|\.idea|node_modules)(\/|$)|\.class$/.test(n));
      const names = Object.keys(zip);
      const parts = [`Files inside:\n${names.map((n) => `- ${n}`).join("\n")}`];
      for (const n of names) {
        const inner = await fileToText(zip[n].slice().buffer as ArrayBuffer, "", n, legacy, true).catch(() => null);
        if (inner?.text) parts.push(`===== ${n} (${inner.note}) =====\n${inner.text}`);
      }
      return { text: parts.join("\n\n"), note: `zip archive, ${names.length} files` };
    }
  }
  if (isTextLike(contentType, filename) || (!/^(image|audio|video)\//.test(contentType) && looksLikeText(bytes))) {
    const raw = new TextDecoder().decode(bytes);
    return { text: /^html?$/.test(ext) ? tidy(decode(raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " "))) : raw, note: "text" };
  }
  return null;
}

/** One part of a long text, cut at a line break, with how to get the rest. */
export function textPart(full: string, offset: number | undefined, size: number): string {
  const start = Math.min(offset ?? 0, full.length);
  let end = Math.min(start + size, full.length);
  if (end < full.length) {
    const lineEnd = full.lastIndexOf("\n", end);
    if (lineEnd > start) end = lineEnd + 1;
  }
  const n = (x: number) => x.toLocaleString("en-US");
  if (end < full.length) return `${full.slice(start, end)}\n\n[Part: characters ${n(start)}–${n(end)} of ${n(full.length)}. NOT complete: call again with offset=${end} for the rest.]`;
  return start > 0 ? `${full.slice(start)}\n\n[Last part: characters ${n(start)}–${n(end)} of ${n(full.length)}.]` : full;
}
