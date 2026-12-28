// Free ATS resume checker page (/ats-resume-checker). Everything happens in the
// visitor's browser: the file is read here, checked here, and never uploaded.
// No fetch/XHR in this file; PDF.js loads only its own code and fonts from /vendor.

import { readResumeFile, readTextUpload, fileKind, FileReadError, tidyResumeText } from "./files.js";
import { readabilityChecks, detectColumns, jobMatch } from "./shared/ats-checks.js";

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const track = (name, params) => { try { if (typeof window.gtag === "function") window.gtag("event", name, params); } catch { /* never break the page */ } };
const ICON = { pass: "✓", warn: "!", fail: "✗" };
const WORD = { pass: "Passed", warn: "Check", fail: "Fix" };

function mount(root) {
  let fileResult = null; // { kind, text, layout? } from an upload

  const fileInput = h("input", { type: "file", id: "ats-file", accept: ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain", class: "visually-hidden" });
  const fileName = h("span", { class: "muted small", "aria-live": "polite" }, "No file chosen");
  const paste = h("textarea", { rows: 8, id: "ats-text", placeholder: "…or paste your resume text here" });
  const ad = h("textarea", { rows: 6, id: "ats-ad", placeholder: "Paste the job ad here to see which of its tools and skills your resume shows" });
  const out = h("div", { class: "checker-results", "aria-live": "polite" });
  const btn = h("button", { class: "btn btn-primary btn-lg", type: "button" }, "Check my resume");

  fileInput.addEventListener("change", async () => {
    const f = fileInput.files && fileInput.files[0];
    fileResult = null;
    if (!f) { fileName.textContent = "No file chosen"; return; }
    fileName.textContent = `Reading ${f.name}…`;
    try {
      fileResult = ["txt", "csv"].includes(fileKind(f.name, f.type))
        ? { kind: "paste", text: tidyResumeText(await readTextUpload(f)) }
        : await readResumeFile(f);
      fileName.textContent = `${f.name} is ready`;
      paste.value = "";
    } catch (err) {
      fileName.textContent = "";
      out.replaceChildren(h("div", { class: "alert alert-error", role: "alert" }, err instanceof FileReadError ? err.message : "Couldn't read that file. Try a PDF or Word file, or paste the text."));
    }
  });

  btn.addEventListener("click", () => {
    const pasted = paste.value.trim();
    const source = pasted ? { kind: "paste", text: tidyResumeText(pasted) } : fileResult;
    if (!source || !source.text.trim()) {
      out.replaceChildren(h("div", { class: "alert alert-warn", role: "alert" }, "Upload your resume or paste its text first."));
      return;
    }
    const twoColumn = source.kind === "pdf" && source.layout ? detectColumns(source.layout).twoColumn : false;
    const r = readabilityChecks(source.text, { kind: source.kind, twoColumn });
    const adText = ad.value.trim();
    const match = adText ? jobMatch(adText, source.text) : null;
    // Fired once the results are ready. score_bucket = share of checks passed (not shown to the visitor).
    const pct = r.total ? Math.round((100 * r.passed) / r.total) : 0;
    track("ats_check_completed", { score_bucket: pct < 40 ? "0-39" : pct < 70 ? "40-69" : "70-100", mode: pasted ? "paste" : "file", job_ad: Boolean(adText) });

    const failing = r.total - r.passed;
    const order = { fail: 0, warn: 1, pass: 2 };
    const checks = [...r.checks].sort((a, b) => order[a.status] - order[b.status]);
    out.replaceChildren(
      h("h2", { id: "results", tabindex: "-1" }, "Your results"),
      h("p", { class: "checker-summary" }, `${r.passed} of ${r.total} checks passed.`, failing ? ` Fix the ${failing} marked below.` : " Nice work."),
      h("ul", { class: "checker-list" }, checks.map((c) => h("li", { class: `check check-${c.status}` },
        h("span", { class: "check-icon", "aria-hidden": "true" }, ICON[c.status]),
        h("div", {},
          h("strong", {}, h("span", { class: "visually-hidden" }, `${WORD[c.status]}: `), c.title),
          h("p", {}, c.detail),
          c.status !== "pass" && c.fix ? h("p", { class: "check-fix" }, h("strong", {}, "How to fix: "), c.fix) : null)))),
      match ? h("section", { class: "checker-match" },
        h("h3", {}, "Job match"),
        match.found.length + match.missing.length === 0
          ? h("p", { class: "muted" }, "We didn't recognise specific tools or skills in this job ad.")
          : [
              h("p", {}, `This job mentions ${match.found.length + match.missing.length} tool${match.found.length + match.missing.length === 1 ? "" : "s"} or skill${match.found.length + match.missing.length === 1 ? "" : "s"} we recognise. Your resume shows ${match.found.length}.`),
              match.found.length ? h("div", {}, h("p", { class: "small strong" }, "In your resume"), h("p", { class: "chips" }, match.found.map((s) => h("span", { class: "chip chip-ok" }, s)))) : null,
              match.missing.length ? h("div", {}, h("p", { class: "small strong" }, "Not found in your resume"), h("p", { class: "chips" }, match.missing.map((s) => h("span", { class: "chip chip-miss" }, s))),
                h("p", { class: "small" }, "Only add a skill if you really have it. If you do, mention it in a bullet that shows how you used it, not just in a list.")) : null,
            ],
        h("p", { class: "muted small" }, "We check the tools and skills we recognise (about 190, from Excel to Kubernetes). We don't judge soft skills, years of experience or duties.")) : null,
      h("div", { class: "checker-cta card" },
        h("p", {}, h("strong", {}, "Want a version tailored to this job?"), " Backed by Facts builds a resume for each job from your real experience, and checks every line against the facts you've confirmed."),
        h("a", { class: "btn btn-primary", href: "/app", "data-cta-location": "body" }, "Build it free →")),
    );
    out.querySelector("#results").focus();
  });

  root.replaceChildren(
    h("div", { class: "checker-grid" },
      h("div", { class: "checker-field" },
        h("label", { for: "ats-file", class: "checker-label" }, "Your resume"),
        h("div", { class: "row" }, h("label", { for: "ats-file", class: "btn" }, "Upload PDF or Word"), fileName),
        fileInput,
        h("label", { for: "ats-text", class: "visually-hidden" }, "Or paste your resume text"),
        paste,
        h("p", { class: "muted small" }, "🔒 Checked on your device. Your resume isn't uploaded or saved.")),
      h("div", { class: "checker-field" },
        h("label", { for: "ats-ad", class: "checker-label" }, "Job ad (optional)"),
        ad)),
    h("p", {}, btn),
    out);
}

const root = document.getElementById("ats-checker");
if (root) mount(root);
