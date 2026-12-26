// Text of old binary Office files (.doc, .ppt), which are common in older course material.
import WordExtractor from "word-extractor";
import * as CFB from "cfb";

export async function legacyOfficeText(bytes: ArrayBuffer, extension: "doc" | "ppt"): Promise<string> {
  const buffer = Buffer.from(bytes);
  if (extension === "doc") {
    // Equations in old Word files are embedded objects, one folder each under "ObjectPool". They
    // have no text, so without a warning a formula sheet looks complete while its formulas are gone.
    const objects = new Set(CFB.read(buffer, { type: "buffer" }).FullPaths.map((p) => p.match(/\/ObjectPool\/([^/]+)/)?.[1]).filter(Boolean)).size;
    const warning = objects ? `[WARNING: ${objects} equations or other embedded objects in this file can't be shown as text and are MISSING below. Download the file to see them.]\n\n` : "";
    const doc = await new WordExtractor().extract(buffer);
    return warning + [doc.getBody(), doc.getFootnotes(), doc.getTextboxes()].filter((t) => t.trim()).join("\n\n");
  }
  const entry = CFB.find(CFB.read(buffer, { type: "buffer" }), "PowerPoint Document");
  if (!entry) throw new Error("not a readable PowerPoint file");
  const data = Buffer.from(entry.content as Uint8Array);
  const out: string[] = [];
  // The file is a tree of records: 2 bytes version (0xF = holds other records), 2 type, 4 length.
  const walk = (from: number, to: number) => {
    for (let at = from; at + 8 <= to; ) {
      const container = (data.readUInt16LE(at) & 0xf) === 0xf;
      const type = data.readUInt16LE(at + 2);
      const start = at + 8;
      const end = Math.min(start + data.readUInt32LE(at + 4), to);
      // Skip templates: master slides (0x3f8), the handout page (0xfc9), and the masters' text list.
      const template = type === 0x03f8 || type === 0x0fc9 || (type === 0x0ff0 && data.readUInt16LE(at) >> 4 === 1);
      if (container) {
        if (!template) walk(start, end);
      }
      else if (type === 0x0fa0) out.push(data.toString("utf16le", start, end)); // Unicode text
      else if (type === 0x0fa8) out.push(data.toString("latin1", start, end));
      at = end;
    }
  };
  walk(0, data.length);
  return out.map((t) => t.replace(/[\r\v]/g, "\n").trim()).filter((t) => t && t !== "*").join("\n\n");
}
