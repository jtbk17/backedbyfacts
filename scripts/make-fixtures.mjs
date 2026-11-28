// Writes test/fixtures/<name>.pdf from the fictional resumes in
// src/eval-fixtures.js, as simple text PDFs (Helvetica, WinAnsi). Run:
//   node scripts/make-fixtures.mjs
// The PDFs are committed, so tests don't need to run this.

import { writeFileSync, mkdirSync } from "node:fs";
import { FIXTURES } from "../src/eval-fixtures.js";

const WIN = { "–": 0x96, "—": 0x97, "•": 0x95, "·": 0xb7, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "é": 0xe9 };

function pdfString(s) {
  let out = "";
  for (const ch of s) {
    const code = WIN[ch] ?? ch.charCodeAt(0);
    if (code > 255) { out += "?"; continue; }
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (code < 32 || code > 126) out += "\\" + code.toString(8).padStart(3, "0");
    else out += ch;
  }
  return `(${out})`;
}

function wrap(line, width = 92) {
  if (line.length <= width) return [line];
  const out = [];
  let cur = "";
  for (const word of line.split(" ")) {
    if ((cur + " " + word).trim().length > width) { out.push(cur); cur = "  " + word; } else cur = (cur ? cur + " " : "") + word;
  }
  if (cur) out.push(cur);
  return out;
}

/** Text → PDF bytes, split over `pages` pages (at least as many as needed). */
export function textToPdf(text, pages = 1) {
  const lines = text.split("\n").flatMap((l) => wrap(l));
  const perPage = Math.max(1, Math.ceil(lines.length / pages));
  const chunks = [];
  for (let i = 0; i < lines.length; i += Math.min(perPage, 58)) chunks.push(lines.slice(i, i + Math.min(perPage, 58)));
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const pageIds = [];
  for (const chunk of chunks) {
    const ops = ["BT", "/F1 10 Tf", "13 TL", "56 790 Td", ...chunk.map((l) => `${pdfString(l)} Tj T*`), "ET"].join("\n");
    const content = add(`<< /Length ${Buffer.byteLength(ops, "latin1")} >>\nstream\n${ops}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let pdf = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(pdf, "latin1")); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1].endsWith("make-fixtures.mjs")) {
  const dir = new URL("../test/fixtures/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const [name, f] of Object.entries(FIXTURES)) {
    const bytes = textToPdf(f.text, f.pages);
    writeFileSync(new URL(`${name}.pdf`, dir), bytes);
    console.log(`test/fixtures/${name}.pdf  ${bytes.length} bytes`);
  }
}
