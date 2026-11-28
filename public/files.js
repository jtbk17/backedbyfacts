// Read resume files IN THE BROWSER — the file itself is never uploaded; only
// the extracted text is sent (exactly as if it had been pasted).
//
//   .pdf   → PDF.js (Mozilla), loaded only when needed
//   .docx  → tiny built-in reader (a .docx is a zip of XML)
//   .txt   → as-is
//   .csv   → handled by the CSV import in lib.js
//
// No DOM APIs here (only DecompressionStream + TextDecoder), so it's testable in Node.

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export class FileReadError extends Error {}

export function fileKind(name = "", type = "") {
  const n = name.toLowerCase();
  if (n.endsWith(".pdf") || type === "application/pdf") return "pdf";
  if (n.endsWith(".docx") || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (n.endsWith(".doc") || type === "application/msword") return "doc";
  if (n.endsWith(".csv") || type === "text/csv") return "csv";
  if (n.endsWith(".txt") || n.endsWith(".md") || type.startsWith("text/")) return "txt";
  if (n.endsWith(".pages") || n.endsWith(".odt") || n.endsWith(".rtf")) return "other-doc";
  return "unknown";
}

// ---------------------------------------------------------------- .docx

/** Extract one file from a zip archive (stored or deflated). */
export async function unzipEntry(buffer, wanted) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find "end of central directory" (scan back over a possible comment).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new FileReadError("not a zip");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new FileReadError("bad zip directory");
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOff = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (name === wanted) {
      const lNameLen = view.getUint16(localOff + 26, true);
      const lExtraLen = view.getUint16(localOff + 28, true);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = bytes.subarray(start, start + compSize);
      if (method === 0) return data;
      if (method !== 8) throw new FileReadError("unsupported zip compression");
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const decodeXml = (s) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, "&");

/** Word document.xml → plain text: one line per paragraph, list items get "- ". */
export function docxXmlToText(xml) {
  const lines = [];
  // <w:p …>…</w:p> paragraphs (the pattern doesn't match <w:pPr>, the paragraph-properties tag).
  for (const [, inner] of xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    let line = "";
    for (const m of inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
      if (m[1] !== undefined) line += decodeXml(m[1]);
      else if (m[0] === "<w:tab/>") line += "\t";
      else line += "\n";
    }
    const isList = /<w:numPr>/.test(inner);
    line = line.replace(/[ \t]+$/g, "");
    lines.push(isList && line.trim() ? `- ${line.trim()}` : line);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function docxToText(buffer) {
  let xml;
  try {
    const raw = await unzipEntry(buffer, "word/document.xml");
    if (!raw) throw new FileReadError("no document.xml");
    xml = new TextDecoder().decode(raw);
  } catch {
    throw new FileReadError("That doesn't look like a valid Word (.docx) file. Try saving it again as .docx, or as PDF.");
  }
  return docxXmlToText(xml);
}

// ---------------------------------------------------------------- .pdf

let pdfjsPromise = null;
function loadPdfJs() {
  // Loaded on demand from our own server (no CDN). Kept as a variable so the
  // bundler leaves it alone.
  const url = "/vendor/pdfjs/pdf.min.mjs";
  pdfjsPromise ??= import(url).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
    return lib;
  });
  return pdfjsPromise;
}

/** Rebuild reading-order lines from PDF.js text items. */
export function pdfItemsToText(items) {
  let out = "";
  for (const it of items) {
    if (typeof it.str !== "string") continue;
    out += it.str;
    if (it.hasEOL) out += "\n";
  }
  return out;
}

export async function pdfToText(buffer, lib = null) {
  const pdfjs = lib || await loadPdfJs();
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,            // never run code from the PDF (defense in depth)
      cMapUrl: "/vendor/pdfjs/cmaps/",   // for Chinese/Japanese/Korean fonts
      cMapPacked: true,
      disableFontFace: true,
    }).promise;
  } catch (err) {
    if (err && err.name === "PasswordException") throw new FileReadError("This PDF is password-protected. Remove the password, or paste the text instead.");
    throw new FileReadError("Couldn't read that PDF. Try exporting it again, or paste the text instead.");
  }
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 30); i++) {
    const page = await doc.getPage(i);
    pages.push(pdfItemsToText((await page.getTextContent()).items).trim());
  }
  await doc.destroy();
  return { text: pages.join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), pages: doc.numPages };
}

// ---------------------------------------------------------------- tidy line breaks

const BULLET_RE = /^\s*(?:[•·▪◦‣●○■□➢►✓✔*–-]|\d{1,2}[.)])\s+/;
const isBullet = (l) => BULLET_RE.test(l);
// Section headings: short ALL-CAPS lines, e.g. "EXPERIENCE", "PROFESSIONAL SUMMARY".
const isHeading = (l) => {
  const t = l.trim();
  return t.length > 1 && t.length <= 40 && /[A-Z]/.test(t) && t === t.toUpperCase() && !/[a-z]/.test(t) && !isBullet(t);
};
// A line that ends like this is clearly unfinished.
// Case-sensitive on purpose: mid-sentence connectors are lowercase, while e.g. "Grade A" is complete.
const ENDS_UNFINISHED = /(?:[,&/(-]|\b(?:and|or|of|to|the|a|an|in|on|for|with|by|from|at|as|into|across|including|via|while|that|which|than|our|my|their|its)\b)\s*$/;

/**
 * Re-join sentences that a PDF (or a copy from a PDF viewer) broke across
 * lines, keep bullets and headings on their own lines, and put a blank line
 * before each section heading. Pure function.
 */
export function tidyResumeText(text) {
  const out = [];
  for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/g, "");
    const t = line.trim();
    const prev = out.length ? out[out.length - 1] : "";
    const joinable = prev.trim() && t && !isBullet(t) && !isHeading(t) && !isHeading(prev)
      && (/^[a-z]/.test(t) || ENDS_UNFINISHED.test(prev));
    if (joinable) {
      out[out.length - 1] = /\w-$/.test(prev) ? prev + t : `${prev} ${t}`;
    } else {
      if (isHeading(t) && prev.trim()) out.push("");
      out.push(isBullet(t) ? t.replace(BULLET_RE, "• ") : line);
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------- entry point

/**
 * Read a resume file and return { kind, text, pages? }.
 * Throws FileReadError with a user-friendly message.
 */
export async function readResumeFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new FileReadError("That file is over 10 MB. Try a smaller export, or paste the text instead.");
  const kind = fileKind(file.name, file.type);
  if (kind === "doc") throw new FileReadError("Old Word files (.doc) can't be read. In Word, use File → Save As → Word Document (.docx) or PDF, then upload that.");
  if (kind === "other-doc") throw new FileReadError("That file type can't be read. Please export it as PDF or Word (.docx).");
  if (kind === "unknown") throw new FileReadError("Please upload a PDF, a Word file (.docx), or a text file.");
  const buffer = await file.arrayBuffer();
  if (kind === "pdf") {
    const { text, pages } = await pdfToText(buffer);
    if (text.replace(/\s/g, "").length < 40) {
      throw new FileReadError("This PDF has no readable text — it's probably a scanned image or photo. Export your resume from Word/Google Docs as PDF, or paste the text instead.");
    }
    return { kind, text: tidyResumeText(text), pages };
  }
  if (kind === "docx") {
    const text = await docxToText(buffer);
    if (!text.trim()) throw new FileReadError("That Word file looks empty. If your resume uses text boxes, save it as PDF and upload that instead.");
    return { kind, text: tidyResumeText(text) };
  }
  return { kind, text: null, buffer }; // txt / csv: handled by the caller
}
