// Read resume files IN THE BROWSER — the file itself is never uploaded; only
// the extracted text is sent (exactly as if it had been pasted).
//
//   .pdf   → PDF.js (Mozilla), loaded only when needed
//   .docx  → tiny built-in reader (a .docx is a zip of XML)
//   .txt   → as-is
//   .csv   → handled by the CSV import in lib.js
//
// No DOM APIs here (only DecompressionStream + TextDecoder), so it's testable in Node.

export const MAX_FILE_BYTES = 5 * 1024 * 1024;  // PDF / Word (plan AT-0.8)
export const MAX_TEXT_BYTES = 1024 * 1024;      // .txt / .csv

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
  const layout = []; // text positions per page, for the ATS checker's two-column check
  for (let i = 1; i <= Math.min(doc.numPages, 30); i++) {
    const page = await doc.getPage(i);
    const items = (await page.getTextContent()).items;
    pages.push(pdfItemsToText(items).trim());
    layout.push({
      width: page.getViewport ? page.getViewport({ scale: 1 }).width : 600,
      items: items.filter((it) => typeof it.str === "string" && it.transform)
        .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width || 0, str: it.str })),
    });
  }
  const numPages = doc.numPages;
  await doc.destroy();
  return { text: pages.join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), pages: numPages, layout };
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
/**
 * What a file really is, from its first bytes (never trust the extension).
 *   pdf  — "%PDF-" in the first 1 KB (the PDF spec allows a short preamble)
 *   zip  — "PK\x03\x04" (a .docx is a zip; checked for word/document.xml later)
 *   ole  — old Office binary (.doc / .xls)
 *   image, exe — common things people pick by mistake
 *   text — no NUL bytes in the first 8 KB
 */
export function sniffBytes(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const starts = (...sig) => sig.every((x, i) => b[i] === x);
  const head = new TextDecoder("latin1").decode(b.subarray(0, 1024));
  if (head.includes("%PDF-")) return "pdf";
  if (starts(0x50, 0x4b, 0x03, 0x04)) return "zip";
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return "ole";
  if (starts(0x4d, 0x5a)) return "exe";
  if (starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff) || starts(0x47, 0x49, 0x46) || (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57)) return "image";
  for (let i = 0; i < Math.min(b.length, 8192); i++) if (b[i] === 0) return "binary";
  return "text";
}

/** Read a .txt / .csv safely: ≤ 1 MB, must really be text; UTF-8, falling back to Windows-1252 (Excel). */
export async function readTextUpload(file) {
  if (file.size > MAX_TEXT_BYTES) throw new FileReadError("That text file is over 1 MB. Please upload a smaller file.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffBytes(bytes) !== "text") throw new FileReadError("That doesn't look like a text file. Please upload a PDF, a Word file (.docx), or a .txt/.csv.");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/**
 * Read a resume file and return { kind, text, pages? }.
 * The file's contents decide how it's read; the extension only picks the
 * error message. Throws FileReadError with a user-friendly message.
 * `opts.pdfjs` lets tests supply a PDF.js stand-in.
 */
export async function readResumeFile(file, opts = {}) {
  if (file.size > MAX_FILE_BYTES) throw new FileReadError("That file is over 5 MB. Try a smaller export, or paste the text instead.");
  const named = fileKind(file.name, file.type);
  const buffer = await file.arrayBuffer();
  const real = sniffBytes(buffer);

  if (real === "pdf") {
    const { text, pages, layout } = await pdfToText(buffer, opts.pdfjs || null);
    if (text.replace(/\s/g, "").length < 40) {
      throw new FileReadError("This PDF has no readable text — it's probably a scanned image or photo. Export your resume from Word/Google Docs as PDF, or paste the text instead.");
    }
    return { kind: "pdf", text: tidyResumeText(text), pages, layout };
  }
  if (real === "zip") {
    const text = await docxToText(buffer); // throws a clear error if it isn't a Word document
    if (!text.trim()) throw new FileReadError("That Word file looks empty. If your resume uses text boxes, save it as PDF and upload that instead.");
    return { kind: "docx", text: tidyResumeText(text) };
  }
  if (real === "ole") throw new FileReadError("Old Word files (.doc) can't be read. In Word, use File → Save As → Word Document (.docx) or PDF, then upload that.");
  if (real === "image") throw new FileReadError("That's an image. Please upload your resume as a PDF or Word file (.docx), or paste the text.");
  if (named === "doc") throw new FileReadError("Old Word files (.doc) can't be read. In Word, use File → Save As → Word Document (.docx) or PDF, then upload that.");
  if (named === "pdf") throw new FileReadError("That file isn't a real PDF. Please export your resume as PDF again, or upload a Word file.");
  if (named === "docx") throw new FileReadError("That doesn't look like a valid Word (.docx) file. Try saving it again as .docx, or as PDF.");
  if (named === "other-doc") throw new FileReadError("That file type can't be read. Please export it as PDF or Word (.docx).");
  throw new FileReadError("Please upload a PDF, a Word file (.docx), or a text file.");
}
