// Resume export (Phase 2d, R22): PDF (vendored pdf-lib) and Word (vendored
// docx), built in the browser from what the server returns AFTER its final
// re-check. Single column, real selectable text, drawn top to bottom so text
// extraction (ATS) reads it in order. Singapore defaults: no photo, date of
// birth, NRIC or marital status (the app never collects them).

export const TEMPLATES = {
  classic: { label: "Classic", name: 20, head: 11.5, body: 10.5, gap: 1.35, margin: 54, serifHeads: true, center: true },
  compact: { label: "Compact", name: 16, head: 10.5, body: 9.5, gap: 1.22, margin: 42, serifHeads: false, center: false },
};

export const DEFAULT_ORDER = ["summary", "experience", "projects", "certifications", "education", "skills"];

/**
 * The resume as ordered blocks; the same structure feeds PDF, Word and tests.
 * `v.order` (optional) changes the order of sections, e.g. education first for
 * a fresh graduate. Sections left out of it keep their default place at the end.
 */
export function resumeBlocks(v) {
  const bySection = (s) => v.lines.filter((l) => l.section === s);
  const blocks = [{ type: "name", text: v.header.name || "" }];
  if (v.header.contact) blocks.push({ type: "contact", text: v.header.contact });
  const add = {
    summary() {
      const summary = bySection("summary");
      if (summary.length) blocks.push({ type: "heading", text: "Summary" }, { type: "para", text: summary.map((l) => l.text).join(" ") });
    },
    experience() {
      if (!v.roles.length) return;
      blocks.push({ type: "heading", text: "Experience" });
      for (const r of v.roles) {
        blocks.push({ type: "role", left: [r.job_title, r.org].filter(Boolean).join(", ") || r.title, right: r.dates || "" });
        for (const l of bySection(`role:${r.id}`)) blocks.push({ type: "bullet", text: l.text });
      }
    },
    projects() { list("projects", "Projects"); },
    certifications() { list("certifications", "Certifications"); },
    education() {
      if (!v.education.length) return;
      blocks.push({ type: "heading", text: "Education" });
      for (const e of v.education) blocks.push({ type: "role", left: e.text, right: e.dates || "", plain: true });
    },
    skills() {
      const skills = (v.resume.skills || []).filter((g) => g.items.length);
      if (!skills.length) return;
      blocks.push({ type: "heading", text: "Skills" });
      for (const g of skills) blocks.push({ type: "para", label: g.group && g.group !== "Skills" ? `${g.group}: ` : "", text: g.items.join(", ") });
    },
  };
  function list(s, title) {
    const ls = bySection(s);
    if (ls.length) { blocks.push({ type: "heading", text: title }); for (const l of ls) blocks.push({ type: "bullet", text: l.text }); }
  }
  const order = Array.isArray(v.order) ? v.order.filter((k) => add[k]) : [];
  for (const k of [...new Set([...order, ...DEFAULT_ORDER])]) add[k]();
  return blocks;
}

const fileName = (v, ext) => `${(v.header.name || "resume").replace(/[^\w-]+/g, "_")}_${(v.posting && v.posting.title || "tailored").replace(/[^\w-]+/g, "_")}.${ext}`.slice(0, 120);

let pdfLibLoading = null;
/** Load pdf-lib only when someone downloads a PDF (it's ~500 KB). */
export function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  return (pdfLibLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/pdf-lib.min.js";
    s.onload = () => (window.PDFLib ? resolve(window.PDFLib) : reject(new Error("PDF library missing")));
    s.onerror = () => { pdfLibLoading = null; reject(new Error("Couldn't load the PDF library")); };
    document.head.append(s);
  }));
}

/**
 * Characters the standard PDF fonts can't draw (e.g. Chinese) are replaced
 * with "?". Returns { text, replaced }.
 */
function safeFor(font) {
  const ok = new Map();
  return (text) => {
    let replaced = 0;
    let out = "";
    for (const ch of String(text || "").replace(/\s+/g, " ")) {
      if (!ok.has(ch)) { try { font.widthOfTextAtSize(ch, 10); ok.set(ch, true); } catch { ok.set(ch, false); } }
      if (ok.get(ch)) out += ch; else { out += "?"; replaced++; }
    }
    return { text: out, replaced };
  };
}

/** Build the PDF. Returns { blob, name, replaced } (replaced = characters shown as "?"). */
export async function buildPdf(v, templateId) {
  const L = await loadPdfLib();
  const t = TEMPLATES[templateId] || TEMPLATES.classic;
  const doc = await L.PDFDocument.create();
  doc.setTitle(`${v.header.name || "Resume"}: resume`);
  doc.setCreator("Backed by Facts");
  doc.setProducer("Backed by Facts");
  const sans = await doc.embedFont(L.StandardFonts.Helvetica);
  const sansBold = await doc.embedFont(L.StandardFonts.HelveticaBold);
  const serifBold = await doc.embedFont(L.StandardFonts.TimesRomanBold);
  const headFont = t.serifHeads ? serifBold : sansBold;
  const safe = { body: safeFor(sans), bold: safeFor(sansBold), head: safeFor(headFont) };
  let replaced = 0;
  const clean = (kind, s) => { const r = safe[kind](s); replaced += r.replaced; return r.text; };

  const W = 595.28, H = 841.89; // A4
  const M = t.margin, width = W - 2 * M;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const ink = L.rgb(0.1, 0.1, 0.1), soft = L.rgb(0.35, 0.35, 0.35);
  const need = (h) => { if (y - h < M) { page = doc.addPage([W, H]); y = H - M; } };
  const wrap = (text, font, size, max) => {
    const words = text.split(" ");
    const lines = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= max || !cur) cur = next;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  };
  const draw = (s, x, font, size, color = ink) => page.drawText(s, { x, y, font, size, color });

  for (const b of resumeBlocks(v)) {
    if (b.type === "name") {
      const s = clean("head", b.text);
      need(t.name * 1.3);
      y -= t.name;
      const x = t.center ? (W - headFont.widthOfTextAtSize(s, t.name)) / 2 : M;
      draw(s, x, headFont, t.name);
      y -= t.name * 0.35;
    } else if (b.type === "contact") {
      for (const line of wrap(clean("body", b.text), sans, t.body, width)) {
        need(t.body * t.gap); y -= t.body * t.gap;
        draw(line, t.center ? (W - sans.widthOfTextAtSize(line, t.body)) / 2 : M, sans, t.body, soft);
      }
      y -= t.body * 0.4;
    } else if (b.type === "heading") {
      need(t.head * 3);
      y -= t.head * 1.4;
      draw(clean("head", b.text.toUpperCase()), M, headFont, t.head);
      y -= 3;
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: soft });
      y -= t.head * 0.3;
    } else if (b.type === "role") {
      const right = clean("body", b.right);
      const rw = right ? sans.widthOfTextAtSize(right, t.body) + 12 : 0;
      const font = b.plain ? sans : sansBold;
      const lines = wrap(clean(b.plain ? "body" : "bold", b.left), font, t.body, width - rw);
      need(t.body * t.gap * (lines.length + 1));
      lines.forEach((line, i) => {
        y -= t.body * t.gap;
        draw(line, M, font, t.body);
        if (i === 0 && right) draw(right, W - M - sans.widthOfTextAtSize(right, t.body), sans, t.body, soft);
      });
      y -= t.body * 0.15;
    } else if (b.type === "bullet") {
      const indent = t.body * 1.2;
      const lines = wrap(clean("body", b.text), sans, t.body, width - indent);
      lines.forEach((line, i) => {
        need(t.body * t.gap); y -= t.body * t.gap;
        if (i === 0) draw("•", M + 2, sans, t.body);
        draw(line, M + indent, sans, t.body);
      });
    } else if (b.type === "para") {
      const label = b.label ? clean("bold", b.label) : "";
      const lw = label ? sansBold.widthOfTextAtSize(label, t.body) : 0;
      const lines = wrap(clean("body", b.text), sans, t.body, width - lw);
      lines.forEach((line, i) => {
        need(t.body * t.gap); y -= t.body * t.gap;
        if (i === 0 && label) draw(label, M, sansBold, t.body);
        draw(line, M + (i === 0 ? lw : 0), sans, t.body);
      });
      y -= t.body * 0.2;
    }
  }
  const bytes = await doc.save();
  return { blob: new Blob([bytes], { type: "application/pdf" }), name: fileName(v, "pdf"), replaced };
}

/** Build the Word file with the vendored docx library. Returns { blob, name }. */
export async function buildDocx(v, templateId) {
  const d = window.docx;
  if (!d) throw new Error("Word library missing");
  const t = TEMPLATES[templateId] || TEMPLATES.classic;
  const { Document, Packer, Paragraph, TextRun, AlignmentType, TabStopType, BorderStyle } = d;
  const pt = (n) => Math.round(n * 2); // docx sizes are half-points
  const headFont = t.serifHeads ? "Times New Roman" : "Arial";
  const kids = [];
  const right = 9000;
  for (const b of resumeBlocks(v)) {
    if (b.type === "name") kids.push(new Paragraph({ alignment: t.center ? AlignmentType.CENTER : AlignmentType.LEFT, children: [new TextRun({ text: b.text, bold: true, size: pt(t.name), font: headFont })] }));
    else if (b.type === "contact") kids.push(new Paragraph({ alignment: t.center ? AlignmentType.CENTER : AlignmentType.LEFT, children: [new TextRun({ text: b.text, size: pt(t.body), color: "555555" })] }));
    else if (b.type === "heading") kids.push(new Paragraph({ spacing: { before: pt(t.head * 6) }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "777777", space: 1 } }, children: [new TextRun({ text: b.text.toUpperCase(), bold: true, size: pt(t.head), font: headFont })] }));
    else if (b.type === "role") kids.push(new Paragraph({ spacing: { before: pt(t.body * 3) }, tabStops: [{ type: TabStopType.RIGHT, position: right }], children: [new TextRun({ text: b.left, bold: !b.plain, size: pt(t.body) }), new TextRun({ text: b.right ? `\t${b.right}` : "", size: pt(t.body), color: "555555" })] }));
    else if (b.type === "bullet") kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: b.text, size: pt(t.body) })] }));
    else if (b.type === "para") kids.push(new Paragraph({ children: [...(b.label ? [new TextRun({ text: b.label, bold: true, size: pt(t.body) })] : []), new TextRun({ text: b.text, size: pt(t.body) })] }));
  }
  const margin = Math.round(t.margin * 20); // twips
  const blob = await Packer.toBlob(new Document({
    creator: "Backed by Facts", title: `${v.header.name || "Resume"}: resume`,
    styles: { default: { document: { run: { font: "Arial" } } } },
    sections: [{ properties: { page: { margin: { top: margin, bottom: margin, left: margin, right: margin } } }, children: kids }],
  }));
  return { blob, name: fileName(v, "docx") };
}

// ---------------------------------------------------------------- cover letters (Phase 4)

/** "2 December 2026" (Singapore / UK style). */
export const letterDate = (d = new Date()) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const signOff = (tone) => (tone === "formal" ? "Yours sincerely," : "Best regards,");

/**
 * The letter as ordered blocks (PDF, Word, copy and tests share it). Only lines
 * the server returned after its final check are used; each paragraph's
 * sentences are joined into one paragraph.
 */
export function letterBlocks(v, date = new Date()) {
  const paras = new Map();
  for (const l of v.lines || []) {
    if (!/^para:\d+$/.test(l.section)) continue;
    paras.set(l.section, [...(paras.get(l.section) || []), l.text]);
  }
  const order = [...paras.keys()].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
  return [
    { type: "name", text: v.header.name || "" },
    v.header.contact && { type: "contact", text: v.header.contact },
    { type: "date", text: letterDate(date) },
    { type: "greeting", text: v.letter.greeting || "Dear Hiring Manager," },
    ...order.map((k) => ({ type: "para", text: paras.get(k).join(" ") })),
    { type: "signoff", text: signOff(v.letter.tone) },
    { type: "signature", text: v.header.name || "" },
  ].filter(Boolean);
}

/** Plain text for "Copy text". */
export function coverLetterText(v, date = new Date()) {
  const b = letterBlocks(v, date);
  const get = (t) => b.filter((x) => x.type === t).map((x) => x.text);
  return [get("name")[0], get("contact")[0], "", get("date")[0], "", get("greeting")[0], "", ...get("para").flatMap((p) => [p, ""]), get("signoff")[0], get("signature")[0]]
    .filter((x, i, all) => x !== undefined && !(x === "" && all[i - 1] === ""))
    .join("\n").trim();
}

const letterFileName = (v, ext) => `Cover_letter_${(v.posting && v.posting.company || "job").replace(/[^\w-]+/g, "_")}_${(v.header.name || "").replace(/[^\w-]+/g, "_")}.${ext}`.replace(/_+\./, ".").slice(0, 120);

/** Cover letter PDF in the Classic look. Returns { blob, name, replaced }. */
export async function buildCoverLetterPdf(v, date = new Date()) {
  const L = await loadPdfLib();
  const t = TEMPLATES.classic;
  const doc = await L.PDFDocument.create();
  doc.setTitle(`${v.header.name || "Cover letter"}: cover letter`);
  doc.setCreator("Backed by Facts");
  doc.setProducer("Backed by Facts");
  const sans = await doc.embedFont(L.StandardFonts.Helvetica);
  const head = await doc.embedFont(L.StandardFonts.TimesRomanBold);
  const safe = { body: safeFor(sans), head: safeFor(head) };
  let replaced = 0;
  const clean = (kind, s) => { const r = safe[kind](s); replaced += r.replaced; return r.text; };
  const W = 595.28, H = 841.89, M = 64, width = W - 2 * M;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const ink = L.rgb(0.1, 0.1, 0.1), soft = L.rgb(0.35, 0.35, 0.35);
  const size = 11, lead = size * 1.45;
  const need = (h) => { if (y - h < M) { page = doc.addPage([W, H]); y = H - M; } };
  const wrap = (text, font, sz, max) => {
    const lines = [];
    let cur = "";
    for (const w of text.split(" ")) {
      const next = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(next, sz) <= max || !cur) cur = next; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  };
  const write = (text, font = sans, color = ink, after = 0) => {
    for (const line of wrap(clean(font === head ? "head" : "body", text), font, font === head ? t.name : size, width)) {
      need(lead); y -= font === head ? t.name : lead;
      page.drawText(line, { x: M, y, font, size: font === head ? t.name : size, color });
    }
    y -= after;
  };
  for (const b of letterBlocks(v, date)) {
    if (b.type === "name") write(b.text, head, ink, 4);
    else if (b.type === "contact") write(b.text, sans, soft, lead);
    else if (b.type === "date") write(b.text, sans, ink, lead * 0.8);
    else if (b.type === "greeting") write(b.text, sans, ink, lead * 0.5);
    else if (b.type === "para") write(b.text, sans, ink, lead * 0.6);
    else if (b.type === "signoff") write(b.text, sans, ink, lead * 0.2);
    else if (b.type === "signature") write(b.text, sans, ink, 0);
  }
  const bytes = await doc.save();
  return { blob: new Blob([bytes], { type: "application/pdf" }), name: letterFileName(v, "pdf"), replaced };
}

/** Cover letter Word file. Returns { blob, name }. */
export async function buildCoverLetterDocx(v, date = new Date()) {
  const d = window.docx;
  if (!d) throw new Error("Word library missing");
  const { Document, Packer, Paragraph, TextRun } = d;
  const pt = (n) => Math.round(n * 2);
  const para = (text, opts = {}) => new Paragraph({ spacing: { after: pt(opts.after ?? 8) }, children: [new TextRun({ text, size: pt(opts.size || 11), bold: !!opts.bold, font: opts.font, color: opts.color })] });
  const kids = letterBlocks(v, date).map((b) => (
    b.type === "name" ? para(b.text, { size: 18, bold: true, font: "Times New Roman", after: 2 })
      : b.type === "contact" ? para(b.text, { color: "555555", after: 16 })
        : b.type === "signoff" ? para(b.text, { after: 2 })
          : para(b.text, { after: b.type === "signature" ? 0 : 10 })));
  const margin = 64 * 20;
  const blob = await Packer.toBlob(new Document({
    creator: "Backed by Facts", title: `${v.header.name || "Cover letter"}: cover letter`,
    styles: { default: { document: { run: { font: "Arial" } } } },
    sections: [{ properties: { page: { margin: { top: margin, bottom: margin, left: margin, right: margin } } }, children: kids }],
  }));
  return { blob, name: letterFileName(v, "docx") };
}
