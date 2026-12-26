// Reading Office files, notebooks and archives as text.
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { fileToText, textPart } from "../src/file-text";
import { minimalPdf } from "./mock-reichman";

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v]))).slice().buffer as ArrayBuffer;
const read = async (bytes: ArrayBuffer, name: string) => (await fileToText(bytes, "application/octet-stream", name))!;
const docx = (body: string) => zip({ "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`, "word/media/image1.png": "x" });

describe("file text", () => {
  it("Word: paragraphs, tables, equations; no duplicated text boxes; mentions pictures", async () => {
    const { text, note } = await read(docx(
      `<w:p><w:r><w:t>שאלה 1 &amp; more</w:t></w:r></w:p>` +
      `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
      `<w:p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>n</m:t></m:r></m:den></m:f></m:oMath></w:p>` +
      `<w:p><mc:AlternateContent><mc:Choice><w:t>box</w:t></mc:Choice><mc:Fallback><w:t>box</w:t></mc:Fallback></mc:AlternateContent></w:p>`), "a.docx");
    expect(text).toContain("שאלה 1 & more");
    expect(text).toMatch(/a\s+\| b/);
    expect(text).toContain("(1)/(n)");
    expect(text.match(/box/g)).toHaveLength(1);
    expect(note).toContain("1 picture");
  });

  it("PowerPoint: slides in presentation order, with notes", async () => {
    const slide = (t: string) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
    const { text } = await read(zip({
      "ppt/presentation.xml": `<p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst>`,
      "ppt/_rels/presentation.xml.rels": `<Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/>`,
      "ppt/slides/slide1.xml": slide("shown second"), "ppt/slides/slide2.xml": slide("shown first"),
      "ppt/slides/_rels/slide2.xml.rels": `<Relationship Id="n" Target="../notesSlides/notesSlide1.xml"/>`,
      "ppt/notesSlides/notesSlide1.xml": slide("remember"),
    }), "a.pptx");
    expect(text).toMatch(/Slide 1 ---\nshown first\n\[Notes\] remember\n\n--- Slide 2 ---\nshown second/);
  });

  it("Excel: cells with their addresses, shared text and formulas", async () => {
    const { text } = await read(zip({
      "xl/workbook.xml": `<sheets><sheet name="הלוואה" sheetId="1" r:id="r1"/></sheets>`,
      "xl/_rels/workbook.xml.rels": `<Relationship Id="r1" Target="worksheets/sheet1.xml"/>`,
      "xl/sharedStrings.xml": `<sst><si><t>קרן</t></si></sst>`,
      "xl/worksheets/sheet1.xml": `<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="2"/><c r="C1"><f>PMT(A2,5,-B2)</f><v>39.5</v></c></row></sheetData>`,
    }), "a.xlsx");
    expect(text).toBe('--- Sheet "הלוואה" ---\nA1: קרן | C1: 39.5 {=PMT(A2,5,-B2)}');
  });

  it("zip archives: lists the files and reads the readable ones", async () => {
    const { text } = await read(zip({ "src/Main.java": "class Main {}", "hw.docx": new Uint8Array(docx("<w:p><w:t>inner</w:t></w:p>")), "pic.png": new Uint8Array([0, 1, 2]) }), "hw.zip");
    expect(text).toContain("- pic.png");
    expect(text).toContain("class Main {}");
    expect(text).toContain("inner");
  });

  it("warns that a scanned PDF has no real text; pictures give null", async () => {
    expect((await read(new Uint8Array(minimalPdf("x")).slice().buffer as ArrayBuffer, "scan.pdf")).note).toContain("WARNING");
    expect(await fileToText(new Uint8Array([0x89, 0x50, 0, 1]).buffer, "image/png", "a.png")).toBeNull();
  });

  it("parts of a long text join back into the whole", () => {
    const full = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
    let joined = "";
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const part: string = textPart(full, offset, 700);
      joined += part.replace(/\n\n\[(Part|Last part):[^\]]*\]$/, "");
      offset = part.includes("NOT complete") ? Number(part.match(/offset=(\d+)/)![1]) : undefined;
    }
    expect(joined).toBe(full);
  });
});

describe("display details found on the live account", () => {
  it("Zoom's UTC times are shown in Israel time, winter and summer; other formats are untouched", async () => {
    const { israelTime } = await import("../src/zoom");
    expect(israelTime("2026-12-30 07:45:00")).toMatch(/Wed.*30 Dec 2026.*09:45/);
    expect(israelTime("2026-07-01 07:45:00")).toMatch(/10:45/);
    expect(israelTime("2026-12-31 23:30:00")).toMatch(/1 Jan 2027.*01:30/);
    expect(israelTime("Mon 26 Oct 11:30")).toBe("Mon 26 Oct 11:30");
  });
});
