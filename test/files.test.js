// Resume file reading: Word (.docx) via the built-in zip reader, PDF via
// PDF.js, and friendly errors for files we can't read.

import { describe, it, expect } from "vitest";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { deflateRawSync } from "node:zlib";
import {
  fileKind, docxToText, docxXmlToText, unzipEntry, pdfItemsToText, pdfToText, readResumeFile, FileReadError, tidyResumeText,
} from "../public/files.js";

const asFile = (buf, name, type = "") => ({ name, type, size: buf.byteLength, arrayBuffer: async () => buf });

async function makeDocx() {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun({ text: "Jane Doe", bold: true })] }),
    new Paragraph("jane@example.com · Singapore"),
    new Paragraph(""),
    new Paragraph("Senior Engineer, Acme & Co\t2021 – Present"),
    new Paragraph({ text: "Cut checkout latency by 40% <fast>", bullet: { level: 0 } }),
    new Paragraph({ children: [new TextRun("Led a team of "), new TextRun({ text: "5", bold: true }), new TextRun(" engineers")], bullet: { level: 0 } }),
  ] }] });
  const buf = await Packer.toBuffer(doc);
  // Node Buffers can sit inside a larger shared ArrayBuffer — take exactly the file's bytes
  // (in the browser, File.arrayBuffer() is already exact).
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

describe("file type detection", () => {
  it.each([
    ["resume.PDF", "", "pdf"], ["cv.docx", "", "docx"], ["old.doc", "", "doc"], ["x.csv", "", "csv"],
    ["notes.txt", "", "txt"], ["r.pages", "", "other-doc"], ["photo.jpg", "image/jpeg", "unknown"],
    ["noext", "application/pdf", "pdf"],
  ])("%s → %s", (name, type, kind) => expect(fileKind(name, type)).toBe(kind));
});

describe("Word (.docx)", () => {
  it("extracts paragraphs, bullets, tabs and special characters", async () => {
    const text = await docxToText(await makeDocx());
    expect(text).toBe([
      "Jane Doe",
      "jane@example.com · Singapore",
      "",
      "Senior Engineer, Acme & Co\t2021 – Present",
      "- Cut checkout latency by 40% <fast>",
      "- Led a team of 5 engineers",
    ].join("\n"));
  });

  it("reads through readResumeFile", async () => {
    const r = await readResumeFile(asFile(await makeDocx(), "Jane CV.docx"));
    expect(r.kind).toBe("docx");
    expect(r.text).toContain("Cut checkout latency by 40%");
  });

  it("ignores tab-stop definitions and paragraph properties", () => {
    const xml = '<w:body><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:tab/><w:t>B &amp; C</w:t></w:r></w:p></w:body>';
    expect(docxXmlToText(xml)).toBe("A \tB & C");
  });

  it("reads stored (uncompressed) and deflated zip entries", async () => {
    // Minimal hand-built zip with one deflated entry.
    const name = new TextEncoder().encode("word/document.xml");
    const content = new TextEncoder().encode('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
    const comp = deflateRawSync(content);
    const local = new Uint8Array(30 + name.length + comp.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, comp.length, true); lv.setUint32(22, content.length, true); lv.setUint16(26, name.length, true);
    local.set(name, 30); local.set(comp, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, comp.length, true); cv.setUint32(24, content.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, 0, true);
    central.set(name, 46);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true); ev.setUint32(12, central.length, true); ev.setUint32(16, local.length, true);
    const zip = new Uint8Array([...local, ...central, ...end]);
    expect(new TextDecoder().decode(await unzipEntry(zip.buffer, "word/document.xml"))).toContain("Hello");
    expect(await docxToText(zip.buffer)).toBe("Hello");
  });

  it("gives a clear error for a broken or fake .docx", async () => {
    const fake = new TextEncoder().encode("this is not a zip at all, just text pretending to be a docx file").buffer;
    await expect(readResumeFile(asFile(fake, "cv.docx"))).rejects.toThrow(/valid Word/);
  });
});

describe("PDF", () => {
  it("joins PDF.js text items into lines", () => {
    expect(pdfItemsToText([
      { str: "Jane Doe", hasEOL: true }, { str: "Senior Engineer", hasEOL: false }, { str: " — Acme", hasEOL: true }, { foo: 1 },
    ])).toBe("Jane Doe\nSenior Engineer — Acme\n");
  });

  const fakePdfjs = (pages, err) => ({
    getDocument: (opts) => {
      fakePdfjs.lastOpts = opts;
      return { promise: err ? Promise.reject(err) : Promise.resolve({
        numPages: pages.length,
        getPage: async (i) => ({ getTextContent: async () => ({ items: pages[i - 1] }) }),
        destroy: async () => {},
      }) };
    },
  });

  it("extracts text from every page and never enables eval", async () => {
    const lib = fakePdfjs([[{ str: "Page one", hasEOL: true }], [{ str: "Page two", hasEOL: true }]]);
    const r = await pdfToText(new ArrayBuffer(8), lib);
    expect(r).toMatchObject({ text: "Page one\n\nPage two", pages: 2 });
    expect(r.layout).toHaveLength(2); // text positions per page, for the ATS checker
    expect(fakePdfjs.lastOpts.isEvalSupported).toBe(false);
  });

  it("explains password-protected PDFs", async () => {
    const lib = fakePdfjs([], Object.assign(new Error("pw"), { name: "PasswordException" }));
    await expect(pdfToText(new ArrayBuffer(8), lib)).rejects.toThrow(/password/);
  });
});

describe("tidying line breaks from PDFs", () => {
  it("re-joins sentences broken by the PDF's line wrapping", () => {
    const pdfText = [
      "Alex Tan",
      "Singapore | alex@example.com",
      "PROFESSIONAL SUMMARY",
      "Data-driven analyst with experience across in-house and agency teams. Skilled at auditing",
      "technical setups, building automation that replaces manual reporting, and turning",
      "performance data into prioritised actions for 22 websites in a",
      "highly regulated environment.",
      "EXPERIENCE",
      "Analyst, Acme Consulting Nov 2025 – Present",
      "• Run monthly audits across ~20 properties, identifying misconfigured events,",
      "inconsistent naming and conversion inflation, and implement the fixes myself.",
      "• Automated monthly reporting, cutting preparation from 3 days to about 5 hours,",
      "including",
      "verification of every finding.",
      "Grade A",
      "Skills: SQL, Python",
    ].join("\n");
    expect(tidyResumeText(pdfText)).toBe([
      "Alex Tan",
      "Singapore | alex@example.com",
      "",
      "PROFESSIONAL SUMMARY",
      "Data-driven analyst with experience across in-house and agency teams. Skilled at auditing technical setups, building automation that replaces manual reporting, and turning performance data into prioritised actions for 22 websites in a highly regulated environment.",
      "",
      "EXPERIENCE",
      "Analyst, Acme Consulting Nov 2025 – Present",
      "• Run monthly audits across ~20 properties, identifying misconfigured events, inconsistent naming and conversion inflation, and implement the fixes myself.",
      "• Automated monthly reporting, cutting preparation from 3 days to about 5 hours, including verification of every finding.",
      "Grade A",
      "Skills: SQL, Python",
    ].join("\n"));
  });

  it("normalizes bullet styles and keeps numbered lists", () => {
    expect(tidyResumeText("- one\n* two\n▪ three\n1. four\n2) five")).toBe("• one\n• two\n• three\n• four\n• five");
  });

  it("joins words hyphenated across lines without adding a space", () => {
    expect(tidyResumeText("Built a data-\ndriven pipeline")).toBe("Built a data-driven pipeline");
  });

  it("doesn't touch text that's already tidy", () => {
    const clean = "Jane Doe\n\nEXPERIENCE\nEngineer, Acme 2020 – 2023\n• Shipped 3 apps";
    expect(tidyResumeText(clean)).toBe(clean);
    expect(tidyResumeText(tidyResumeText(clean))).toBe(clean);
  });
});

describe("files we can't read get helpful messages", () => {
  it.each([
    ["old.doc", /Save As/],
    ["resume.pages", /export it as PDF/],
    ["photo.jpg", /PDF, a Word file/],
  ])("%s", async (name, msg) => {
    await expect(readResumeFile(asFile(new ArrayBuffer(10), name))).rejects.toThrow(msg);
  });
  it("rejects files over 10 MB", async () => {
    await expect(readResumeFile({ name: "big.pdf", type: "", size: 11 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) }))
      .rejects.toBeInstanceOf(FileReadError);
  });
});
