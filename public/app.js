// Resume Tailor — frontend. Vanilla JS, hash routes, no framework.
//
// SAFETY: every piece of text (especially AI output) is rendered with
// textContent via h(). This file never assigns innerHTML.

import { numberSpans, unsourcedNumbers, hasNumber } from "./shared/numbers.js";
import { isVague, strength } from "./shared/quality.js";
import { readResumeFile, readTextUpload, fileKind, FileReadError, tidyResumeText } from "./files.js";
import {
  formatScore, createNudge, parseSkills,
  parseCsv, isTemplateCsv, templateCsvToReview, csvToText,
} from "./lib.js";

const MAX_RESUME = 30000;
const MAX_JOB = 20000;
const FACT_MAX = 500;

// ---------------------------------------------------------------- DOM helper

/** h("div", { class: "x", onclick: fn, value: "..." }, child, "text", [more]) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}
/**
 * Replace an element's contents. Like el.replaceChildren(...), but skips null,
 * undefined and false (the browser's own version would show them as the text
 * "null" or "false").
 */
function put(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const $ = (sel) => document.querySelector(sel);

/** Text with flagged numbers wrapped in <mark> (built from text nodes only). */
function markNumbers(text, flags) {
  const frag = document.createDocumentFragment();
  const set = new Set(flags || []);
  let last = 0;
  for (const s of numberSpans(text)) {
    if (!set.has(s.value)) continue;
    frag.append(text.slice(last, s.start), h("mark", { class: "flag", title: "This number isn't in what you typed — please check it" }, text.slice(s.start, s.end)));
    last = s.end;
  }
  frag.append(text.slice(last));
  return frag;
}

function counter(textarea, max) {
  const el = h("span", { class: "count" });
  const update = () => {
    el.textContent = `${textarea.value.length.toLocaleString()} / ${max.toLocaleString()}`;
    el.classList.toggle("over", textarea.value.length > max);
  };
  textarea.addEventListener("input", update);
  update();
  return el;
}

const alertBox = (kind, ...msg) => h("div", { class: `alert alert-${kind}`, role: kind === "error" ? "alert" : "status" }, ...msg);
const spinner = (msg) => h("div", { class: "busy" }, h("span", { class: "spinner" }), msg);

function status() {
  const el = h("div", { class: "status-slot" });
  el.set = (kind, ...msg) => put(el, kind ? alertBox(kind, ...msg) : "");
  el.busy = (msg) => put(el, spinner(msg));
  el.clear = () => put(el, );
  return el;
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

// Plain-language names for fact kinds (no "R1" / "G" codes in the UI).
const KIND_NAMES = { P: "Projects", C: "Certifications", G: "Other background" };
function kindLabel(kind, roles) {
  const r = roles.find((x) => x.id === kind);
  return r ? (r.title || "Untitled role") : (KIND_NAMES[kind] || "Unassigned");
}

function kindSelect(roles, value, onchange) {
  const roleOpts = roles.map((r) => h("option", { value: r.id, selected: r.id === value }, r.title || "Untitled role"));
  const otherOpts = [["P", "Project"], ["C", "Certification"], ["G", "Other background (languages, awards…)"]]
    .map(([v, label]) => h("option", { value: v, selected: v === value }, label));
  const missing = value && !roles.some((r) => r.id === value) && !["P", "C", "G"].includes(value)
    ? [h("option", { value, selected: true }, "Choose where this belongs…")] : [];
  return h("select", { "aria-label": "Where this fact belongs", onchange: (e) => onchange && onchange(e.target.value) },
    missing,
    roles.length ? h("optgroup", { label: "Jobs" }, roleOpts) : null,
    h("optgroup", { label: "Other" }, otherOpts));
}

// ---------------------------------------------------------------- API

class ApiError extends Error {
  constructor(status, err) { super(err.message || `Request failed (${status})`); this.status = status; this.code = err.code; this.field = err.field; }
}

/** quiet: don't jump to the sign-in screen on 401 (used for "am I signed in?" checks). */
async function api(method, path, body, { quiet = false } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, { message: "Network error — check your connection and try again." });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !quiet && !path.startsWith("/api/auth/")) { state.me = null; go("signin"); }
    throw new ApiError(res.status, data.error || {});
  }
  return data;
}

// ---------------------------------------------------------------- state + router

const state = { me: null, job: "", importResult: null, interview: null };

function go(name) { if (location.hash !== `#/${name}`) location.hash = `#/${name}`; else render(); }

const routes = { signin: SignIn, onboarding: Onboarding, review: Review, bank: Bank, interview: Interview, tailor: Tailor, resume: ResumePage, tracker: Tracker, "cover-letter": CoverLetterPage };
/** Where a signed-in user lands: tailor if they have facts, review if facts are waiting, else import. */
const home = () => (state.me.factCount ? "tailor" : state.me.reviewCount ? "review" : "onboarding");

async function render() {
  const [name = "", ...rest] = location.hash.replace(/^#\/?/, "").split("?")[0].split("/");
  const param = rest.map(decodeURIComponent).join("/");
  // The email-login page must run even when signed in (e.g. switching accounts).
  if (name === "email-login") return showView(EmailLogin, "email-login");
  // Email answer and unsubscribe links work signed in or out.
  if (name === "outcome") return showView(Outcome, "outcome");
  if (name === "unsubscribe") return showView(Unsubscribe, "unsubscribe");
  if (!state.me && name !== "signin") return go("signin");
  if (state.me && (!routes[name] || name === "signin")) return go(home());
  return showView(() => routes[name](param), name);
}

/**
 * A page view for this app screen: only its name goes to our server, which passes
 * it to GA4 when the visitor's consent allows (no Google code runs in the app).
 * Counted once per screen change, not on redraws.
 */
let lastScreen = null;
function trackScreen(name) {
  const key = location.hash.split("?")[0];
  if (!name || key === lastScreen) return;
  lastScreen = key;
  fetch("/api/pv", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ route: name }), keepalive: true, credentials: "same-origin" }).catch(() => {});
}

async function showView(viewFn, name = "") {
  trackScreen(name);
  $("#nav").hidden = !state.me;
  document.querySelectorAll("#nav [data-route]").forEach((a) =>
    a.classList.toggle("active", a.dataset.route === name || (name === "resume" && a.dataset.route === "tailor") || (name === "cover-letter" && a.dataset.route === "tracker") || ((name === "review" || name === "onboarding") && a.dataset.route === "bank")));
  updateNavBadge();

  const view = $("#view");
  put(view, spinner("Loading…"));
  try {
    put(view, await viewFn());
  } catch (err) {
    put(view, alertBox("error", err.message));
  }
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function refreshMe() {
  // Quiet: being signed out is normal here (e.g. opening an emailed link in a new tab);
  // render() decides where to go, so links like #/email-login keep their token.
  try {
    const me = await api("GET", "/api/session", undefined, { quiet: true });
    state.me = me && me.email ? me : null;
  } catch { state.me = null; }
}

// ================================================================ views

/** Getting-started progress: Import → Review → Tailor (shown until you have facts). */
function journey(n) {
  if (state.me && state.me.factCount > 0) return null;
  return h("ol", { class: "stepper", "aria-label": `Getting started: step ${n} of 3` },
    ["Import your resume", "Review", "Tailor to a job"].map((label, i) =>
      h("li", { class: i + 1 < n ? "done" : i + 1 === n ? "current" : "" }, h("span", { class: "num" }, i + 1 < n ? "✓" : String(i + 1)), label)));
}

// ---------------------------------------------------------------- sign in
async function SignIn() {
  const opts = await api("GET", "/api/auth/options").catch(() => ({}));
  const err = new URLSearchParams(location.hash.split("?")[1] || "").get("error");
  const st = status();
  const email = h("input", { type: "email", placeholder: "you@example.com", autocomplete: "email", required: true, "aria-label": "Email for dev sign-in" });

  // "Email me a sign-in link"
  const linkSt = status();
  const linkEmail = h("input", { type: "email", placeholder: "you@example.com", autocomplete: "email", required: true, "aria-label": "Email address" });
  const linkBtn = h("button", { class: "btn btn-block", type: "submit" }, "Email me a sign-in link");
  const linkForm = h("form", { class: "stack", onsubmit: async (e) => {
    e.preventDefault();
    linkBtn.disabled = true;
    linkSt.busy("Sending…");
    try {
      const res = await api("POST", "/api/auth/email", { email: linkEmail.value });
      put(linkForm, alertBox("ok",
        h("strong", {}, "Check your inbox. "),
        `If ${linkEmail.value.trim()} can sign in, a link is on its way. It works once and expires in 15 minutes. Check spam if you don't see it.`,
        res.devLink ? h("div", { class: "mt-s" }, "Dev mode: ", h("a", { href: res.devLink }, "open the sign-in link")) : null));
    } catch (ex) {
      linkBtn.disabled = false;
      linkSt.set("error", ex.message);
    }
  } }, linkEmail, linkBtn, linkSt);

  return h("section", { class: "card narrow" },
    h("img", { class: "hero-logo", src: "/favicon.svg", alt: "", width: 48, height: 48 }),
    h("h1", { class: "hero-title" }, "Tailor your resume to any job — without making anything up"),
    h("ul", { class: "benefits" },
      h("li", {}, "Import your resume once — PDF, Word or text"),
      h("li", {}, "Paste a job ad, get a tailored resume in about a minute"),
      h("li", {}, "Every line is checked against what you actually did")),
    err && alertBox("error", err),
    opts.google && h("a", { class: "btn btn-primary btn-block", href: "/api/auth/google" }, "Sign in with Google"),
    opts.google && opts.email && h("div", { class: "divider" }, h("span", {}, "or")),
    opts.email && linkForm,
    !opts.google && !opts.email && !opts.dev && alertBox("warn", "Sign-in isn't configured yet. See the README for setup."),
    h("p", { class: "muted small mt" }, "New here? Either option creates your account. By signing in you agree to our ", h("a", { href: "/privacy" }, "privacy policy"), "."),
    opts.dev && h("form", { class: "stack mt", onsubmit: async (e) => {
      e.preventDefault();
      st.busy("Signing in…");
      try {
        await api("POST", "/api/auth/dev", { email: email.value });
        await refreshMe();
        go("");
      } catch (ex) { st.set("error", ex.message); }
    } },
      h("p", { class: "muted small" }, "Local dev sign-in (only works on localhost):"),
      email,
      h("button", { class: "btn", type: "submit" }, "Dev sign in")),
    st);
}

// ---------------------------------------------------------------- email sign-in link landing page
async function EmailLogin() {
  const token = new URLSearchParams(location.hash.split("?")[1] || "").get("token") || "";
  // Remove the token from the address bar and history right away.
  history.replaceState(null, "", "/#/email-login");
  try {
    await api("POST", "/api/auth/email/verify", { token });
    await refreshMe();
    toast("You're signed in.");
    setTimeout(() => go(state.me ? home() : "onboarding"), 0);
    return spinner("Signing you in…");
  } catch (err) {
    return h("section", { class: "card narrow" },
      h("h1", {}, "That link didn't work"),
      alertBox("error", err.message),
      h("a", { class: "btn btn-primary", href: "#/signin" }, "Get a new link"));
  }
}

// ---------------------------------------------------------------- onboarding

async function Onboarding() {
  const st = status();
  const finishImport = async (data, notes) => {
    state.importResult = { ...data, notes: notes || [] };
    await refreshMe();
    go("review");
  };
  const ta = h("textarea", { rows: 14, class: "resume-text", spellcheck: false, placeholder: "Paste the full text of your resume here…", "aria-label": "Resume text" });
  // Text copied out of a PDF viewer has the same broken lines — tidy it on paste.
  ta.addEventListener("paste", (e) => {
    const pasted = e.clipboardData && e.clipboardData.getData("text/plain");
    if (!pasted || !pasted.includes("\n")) return;
    e.preventDefault();
    ta.setRangeText(tidyResumeText(pasted), ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input"));
  });
  const btn = h("button", { class: "btn btn-primary", onclick: async () => {
    if (!ta.value.trim()) return st.set("error", "Paste your resume first.");
    if (ta.value.length > MAX_RESUME) return st.set("error", `Resume is too long (max ${MAX_RESUME.toLocaleString()} characters).`);
    btn.disabled = true;
    st.busy("Reading your resume… this can take up to a minute.");
    try {
      await finishImport(await api("POST", "/api/import", { text: ta.value, source: fromFile ? "upload" : "paste" })); // analytics: where the text came from
    } catch (err) {
      btn.disabled = false;
      st.set("error", err.message);
    }
  } }, "Import");

  // ---- File upload. Files are read here in the browser; only their text is used.
  //   PDF / Word (.docx) / .txt → text goes into the box to check, then Extract
  //   our CSV template          → straight to review (no AI)
  //   any other CSV             → readable text in the box
  let fromFile = false; // the text came from an uploaded file (analytics: resume_started source)
  const setText = (t) => { ta.value = t; fromFile = true; ta.dispatchEvent(new Event("input")); };
  async function handleFile(file) {
    if (!file) return;
    const kind = fileKind(file.name, file.type);
    st.busy(`Reading ${file.name}…`);
    try {
      if (kind === "csv" || kind === "txt") {
        const content = await readTextUpload(file);
        if (kind === "txt") {
          setText(content);
          return st.set("ok", `Loaded ${file.name}. Check the text, then click Import.`);
        }
        const rows = parseCsv(content);
        if (!rows.length) return st.set("error", "That CSV is empty.");
        if (isTemplateCsv(rows)) {
          const { review, warnings } = templateCsvToReview(rows);
          st.busy("Adding your rows…");
          return await finishImport(await api("POST", "/api/import/csv", review), warnings);
        }
        setText(csvToText(rows));
        return st.set("ok", `Converted ${file.name} (${rows.length - 1} rows) to text. Check it, then click Import.`);
      }
      const { text, pages } = await readResumeFile(file);
      setText(text);
      ta.scrollIntoView({ block: "nearest" });
      const where = pages ? `${pages} page${pages > 1 ? "s" : ""} from ${file.name}` : file.name;
      st.set(text.length > MAX_RESUME ? "warn" : "ok",
        text.length > MAX_RESUME
          ? `Read ${where}, but it's longer than ${MAX_RESUME.toLocaleString()} characters. Trim it below before clicking Import.`
          : `Read ${where}. Check the text below (fix anything that came out jumbled), then click Import.`);
    } catch (err) {
      st.set("error", err instanceof FileReadError ? err.message : "Couldn't read that file. Try a PDF or Word (.docx) export, or paste the text.");
    }
  }

  const fileInput = h("input", {
    type: "file", class: "file-input", "aria-label": "Upload your resume (PDF or Word)",
    accept: ".pdf,.docx,.doc,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    onchange: (e) => { const f = e.target.files[0]; e.target.value = ""; handleFile(f); },
  });
  const drop = h("div", { class: "dropzone" },
    h("div", { class: "dropzone-icon", "aria-hidden": "true" }, "📄"),
    h("strong", {}, "Upload your resume"),
    h("span", { class: "muted small" }, "PDF or Word (.docx) — drag it here, or"),
    h("label", { class: "btn btn-primary" }, fileInput, "Choose file"),
    h("span", { class: "muted small" }, "Your file is read on your device. Only its text is used."));
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "dragend"]) drop.addEventListener(ev, () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); handleFile(e.dataTransfer.files[0]); });

  return h("section", { class: "card" },
    journey(1),
    h("h1", {}, "Import your resume"),
    h("p", { class: "muted" }, "The AI splits it into jobs, facts and skills, copying your wording. Everything comes in as \"needs review\": nothing is used until you confirm it."),
    (state.me.factCount > 0 || state.me.reviewCount > 0) && alertBox("ok", "Importing adds to your facts. Anything already in your bank is skipped, so you can import a LinkedIn PDF after your resume."),
    drop,
    h("div", { class: "divider" }, h("span", {}, "or paste the text")),
    h("label", { class: "field" }, ta, counter(ta, MAX_RESUME)),
    h("div", { class: "row" }, btn, h("a", { class: "btn btn-ghost", href: "#/bank" }, "Skip — type it in myself")),
    st,
    h("p", { class: "muted small mt" }, "Keep your work history in a spreadsheet? Fill in our ",
      h("a", { href: "/resume-template.csv", download: "resume-template.csv" }, "CSV template"),
      " and upload it above — it's imported exactly, without the AI."));
}

// ---------------------------------------------------------------- review (Phase 1)
//
// Imported facts arrive as "needs review". Nothing is used for tailoring until
// it's confirmed. Grouped by job; each fact can be confirmed, edited, split,
// deleted, or ticked and merged with others in the same group.

const TYPE_LABELS = {
  achievement: "Achievement", responsibility: "Responsibility", project: "Project", certification: "Certification",
  award: "Award", education: "Education", volunteer: "Volunteering", other: "Other",
};
const defaultType = (kind) => ({ P: "project", C: "certification", G: "other" }[kind] || "achievement");
const LEFT_OUT_REASONS = {
  number_not_in_source: "has a number that isn't in your file",
  org_not_in_source: "names an organisation that isn't in your file",
  too_long: "is longer than 500 characters",
};
const metricLabel = (m) => [`${m.value}${m.unit === "%" ? "%" : m.unit ? ` ${m.unit}` : ""}`, m.label].filter(Boolean).join(" ");

/** Small chips for a fact's numbers and skills. */
function factChips(f) {
  const items = [
    ...(f.metrics || []).map((m) => h("span", { class: "chip chip-metric" }, metricLabel(m))),
    ...(f.skills || []).map((s) => h("span", { class: "chip" }, s)),
  ];
  return items.length ? h("div", { class: "chips fact-chips" }, items) : null;
}

/** "Add a number" nudge (AT-1.8): the answer is stored exactly as typed. */
function numberNudge(f, onDone) {
  const st = status();
  const value = h("input", { type: "text", inputmode: "decimal", "aria-label": "Number", placeholder: "e.g. 35", class: "nudge-num" });
  const unit = h("input", { type: "text", "aria-label": "Unit", placeholder: "%, $, users…", class: "nudge-unit" });
  const label = h("input", { type: "text", "aria-label": "What it measures", placeholder: "e.g. more visitors in 6 months" });
  const add = h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: async () => {
    if (!hasNumber(value.value)) return st.set("error", "Enter a number, e.g. 35 or 1,200.");
    add.disabled = true;
    try {
      await api("POST", `/api/facts/${f.id}/metrics`, { value: value.value, unit: unit.value, label: label.value });
      await onDone("Number added");
    } catch (err) { add.disabled = false; st.set("error", err.message); }
  } }, "Add number");
  const skip = h("button", { class: "btn btn-sm btn-ghost", type: "button", onclick: async () => {
    try { await api("POST", `/api/facts/${f.id}/dismiss-nudge`); await onDone(); } catch (err) { st.set("error", err.message); }
  } }, "Not now");
  return h("div", { class: "alert alert-warn nudge", role: "group", "aria-label": "Add a number" },
    h("strong", {}, "Add a number? "), "By how much? Roughly how many? Over what period? Only add numbers you know are true.",
    h("div", { class: "nudge-fields mt-s" }, value, unit, label),
    h("div", { class: "row mt-s" }, add, skip),
    st);
}

/** Fact bank strength meter (AT-1.9). */
function strengthCard(facts, reviewCount) {
  const s = strength(facts);
  const fill = h("div", { class: `meter-fill ${s.level === "Strong" ? "good" : ""}` });
  fill.style.width = `${Math.min(100, Math.round((s.count / 30) * 100))}%`; // CSSOM, allowed by the CSP
  return h("section", { class: "card strength", "aria-label": "Fact bank strength" },
    h("div", { class: "row strength-head" },
      h("h2", { class: "section-label" }, "Fact bank strength"),
      h("span", { class: `tag level-${s.level.toLowerCase().replace(/\s+/g, "-")}` }, s.level)),
    h("div", { class: "meter", role: "img", "aria-label": `${s.count} of 30 facts needed for Strong` }, fill),
    h("p", { class: "strong strength-summary" }, s.summary),
    h("p", { class: "muted small" }, s.prompt, s.quantifiedPct < 50 && s.count ? " · Facts with numbers make stronger resumes." : ""),
    Object.keys(s.byType).length > 0 && h("div", { class: "chips" },
      Object.entries(s.byType).map(([t, n]) => h("span", { class: "chip" }, `${TYPE_LABELS[t] || t} · ${n}`))),
    reviewCount > 0 && h("p", { class: "muted small mt-s" }, `+${reviewCount} waiting for review (not counted yet)`));
}

/** Add or edit a fact: text, where it belongs, and optional details (R8). */
function factForm({ roles, fact = null, kind = "G", onSaved, onCancel, onDelete, preset = {} }) {
  // preset (new facts only): { skills, source } e.g. from the gap finder ({ source: "gap_prompt" }).
  const f = fact || { text: "", kind, type: "", context_org: "", metrics: [], skills: preset.skills || [] };
  const isRole = (x) => roles.some((r) => r.id === x);
  let k = f.kind;
  const ta = h("textarea", { rows: 3, value: f.text, "aria-label": fact ? "Fact" : "New fact", placeholder: "One concrete thing you did — with real numbers if you have them" });
  const typeSel = h("select", { "aria-label": "Type" },
    Object.entries(TYPE_LABELS).map(([v, l]) => h("option", { value: v, selected: v === (f.type || defaultType(k)) }, l)));
  const org = h("input", { type: "text", value: f.context_org || "", "aria-label": "Organisation", placeholder: "e.g. client, school or issuer" });
  const orgField = h("label", { class: "field" }, h("span", { class: "label" }, "Organisation (optional)"), org);
  orgField.hidden = isRole(k);
  const belongs = kindSelect(roles, k, (v) => { k = v; orgField.hidden = isRole(v); if (!fact) typeSel.value = defaultType(v); });

  const metrics = [...(f.metrics || [])];
  const chips = h("div", { class: "chips" });
  const drawMetrics = () => put(chips, ...metrics.map((m, i) => h("span", { class: "skill-chip" }, metricLabel(m),
    h("button", { type: "button", "aria-label": `Remove ${metricLabel(m)}`, onclick: () => { metrics.splice(i, 1); drawMetrics(); } }, "×"))));
  drawMetrics();
  const mValue = h("input", { type: "text", inputmode: "decimal", "aria-label": "Number", placeholder: "e.g. 35", class: "nudge-num" });
  const mUnit = h("input", { type: "text", "aria-label": "Unit", placeholder: "%, $, users…", class: "nudge-unit" });
  const mLabel = h("input", { type: "text", "aria-label": "What it measures", placeholder: "e.g. faster page loads" });
  const takeMetric = () => {
    if (!mValue.value.trim()) return true;
    if (!hasNumber(mValue.value)) return false;
    metrics.push({ value: mValue.value.trim(), unit: mUnit.value.trim(), label: mLabel.value.trim() });
    mValue.value = ""; mUnit.value = ""; mLabel.value = "";
    drawMetrics();
    return true;
  };
  const skills = h("input", { type: "text", value: (f.skills || []).join(", "), "aria-label": "Skills used", placeholder: "e.g. SQL, Tableau" });

  const more = h("details", { class: "more-details", open: !!(fact ? (fact.metrics.length || fact.skills.length || fact.context_org) : (preset.skills && preset.skills.length)) },
    h("summary", {}, "More details (optional)"),
    h("label", { class: "field" }, h("span", { class: "label" }, "Type"), typeSel),
    orgField,
    h("div", { class: "field" }, h("span", { class: "label" }, "Numbers"), chips,
      h("div", { class: "nudge-fields" }, mValue, mUnit, mLabel),
      h("button", { class: "btn btn-sm", type: "button", onclick: () => { if (!takeMetric()) { toast("Enter one number, e.g. 35"); mValue.focus(); } } }, "+ Add number")),
    h("label", { class: "field" }, h("span", { class: "label" }, "Skills used"), skills));

  return editorShell({
    fields: [ta, counter(ta, 500), h("label", { class: "field-inline" }, h("span", {}, "Belongs to"), belongs), more],
    saveLabel: fact ? "Save" : "Add fact",
    onSave: async (st) => {
      if (!takeMetric()) return st.set("error", "That number isn't valid — enter one number, e.g. 35.");
      const body = { text: ta.value, kind: k, type: typeSel.value, context_org: isRole(k) ? "" : org.value, metrics, skills: parseSkills(skills.value), ...(!fact && preset.source ? { source: preset.source } : {}) };
      if (fact) await api("PUT", `/api/facts/${fact.id}`, body);
      else await api("POST", "/api/facts", body);
      await onSaved(fact ? "Fact saved" : "Fact added");
    },
    onCancel,
    onDelete,
  });
}

async function Review() {
  const data = await api("GET", "/api/review");
  const root = h("div", { class: "review" });
  const reload = async (msg) => {
    await refreshMe();
    updateNavBadge();
    const y = window.scrollY;
    const fresh = await Review();
    root.replaceWith(fresh);
    window.scrollTo(0, y);
    if (msg) toast(msg);
  };

  const res = state.importResult;
  const summary = res && h("section", { class: "card import-summary" },
    alertBox(res.added ? "ok" : "warn",
      h("strong", {}, res.added ? `${res.added} fact${res.added === 1 ? "" : "s"} added for review.` : "No new facts were added."),
      res.skipped ? ` ${res.skipped} already in your bank ${res.skipped === 1 ? "was" : "were"} skipped.` : ""),
    res.leftOut && res.leftOut.length > 0 && h("details", { class: "left-out" },
      h("summary", {}, `${res.leftOut.length} line${res.leftOut.length === 1 ? "" : "s"} left out`),
      h("p", { class: "muted small" }, "We never save something the AI may have made up. If one of these is right, add it yourself from My facts."),
      h("ul", { class: "notes" }, res.leftOut.map((x) => h("li", {}, x.text, h("span", { class: "muted small" }, ` — ${LEFT_OUT_REASONS[x.reason] || "couldn't be checked"}`))))),
    res.notes && res.notes.length > 0 && alertBox("warn", h("strong", {}, "Notes from your CSV:"), h("ul", { class: "notes" }, res.notes.map((w) => h("li", {}, w)))),
    h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { state.importResult = null; summary.remove(); } }, "Hide"));

  if (!data.count) {
    state.importResult = null;
    append(root, [summary, h("section", { class: "card empty-state" },
      h("h1", {}, "All reviewed"),
      h("p", { class: "muted" }, "Every fact is confirmed. Only confirmed facts go into your resumes."),
      h("div", { class: "row" }, h("a", { class: "btn btn-primary", href: "#/tailor" }, "Tailor a resume →"), h("a", { class: "btn", href: "#/bank" }, "See my facts")))]);
    return root;
  }

  const reviewItem = (f, selected, onSelect) => {
    const li = h("li", { class: "review-item" });
    const short = f.text.length > 40 ? `${f.text.slice(0, 40)}…` : f.text;
    const showView = () => put(li, 
      h("div", { class: "review-row" },
        h("input", { type: "checkbox", class: "merge-pick", "aria-label": `Select "${short}" to merge`, checked: selected.has(f.id),
          onchange: (e) => { if (e.target.checked) selected.add(f.id); else selected.delete(f.id); onSelect(); } }),
        h("div", { class: "grow" }, h("p", { class: "fact-text" }, f.text), factChips(f))),
      isVague(f) && !f.nudge_dismissed ? numberNudge(f, reload) : null,
      h("div", { class: "row review-actions" },
        h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: async (e) => {
          e.currentTarget.disabled = true;
          await api("POST", "/api/facts/confirm", { ids: [f.id] }); await reload("Confirmed");
        } }, "Confirm"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: showEdit }, "Edit"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: showSplit }, "Split"),
        h("button", { class: "btn btn-ghost btn-sm text-danger", type: "button", onclick: async () => {
          if (!confirm("Delete this fact?")) return;
          await api("DELETE", `/api/facts/${f.id}`); await reload("Fact deleted");
        } }, "Delete")));
    const showEdit = () => {
      const ta = h("textarea", { rows: 3, value: f.text, "aria-label": "Edit fact" });
      put(li, editorShell({
        fields: [ta, counter(ta, 500)],
        onSave: async () => { await api("PUT", `/api/facts/${f.id}`, { text: ta.value }); await reload("Fact saved"); },
        onCancel: showView,
      }));
      ta.focus();
    };
    const showSplit = () => {
      const list = h("div", { class: "stack" });
      const addBox = (value = "") => {
        const ta = h("textarea", { rows: 2, value, "aria-label": `Part ${list.children.length + 1}` });
        list.append(ta);
        return ta;
      };
      addBox(f.text); const second = addBox("");
      put(li, editorShell({
        fields: [h("p", { class: "muted small" }, "Write each part as its own fact. The original is replaced by these."), list,
          h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => addBox("").focus() }, "+ Another part")],
        saveLabel: "Save parts",
        onSave: async (st) => {
          const texts = [...list.querySelectorAll("textarea")].map((t) => t.value.trim()).filter(Boolean);
          if (texts.length < 2) return st.set("error", "Write at least two parts.");
          await api("POST", `/api/facts/${f.id}/split`, { texts });
          await reload(`Split into ${texts.length} facts`);
        },
        onCancel: showView,
      }));
      second.focus();
    };
    showView();
    return li;
  };

  const groupCard = (g) => {
    const selected = new Set();
    const mergeSlot = h("div", {});
    const mergeBtn = h("button", { class: "btn btn-sm", type: "button", hidden: true, onclick: () => {
      const picked = g.facts.filter((f) => selected.has(f.id));
      const ta = h("textarea", { rows: 3, "aria-label": "Merged fact", value: picked.map((f) => f.text.replace(/[.\s]+$/, "")).join("; ") });
      put(mergeSlot, editorShell({
        fields: [h("p", { class: "muted small" }, `Write the merged fact in your own words. It replaces the ${picked.length} you picked.`), ta, counter(ta, 500)],
        saveLabel: "Save merged fact",
        onSave: async () => { await api("POST", "/api/facts/merge", { ids: picked.map((f) => f.id), text: ta.value }); await reload("Facts merged"); },
        onCancel: () => put(mergeSlot, ),
      }));
      ta.focus();
    } }, "Merge selected");
    const onSelect = () => { mergeBtn.hidden = selected.size < 2; mergeBtn.textContent = `Merge ${selected.size} selected`; };
    const name = [g.title, g.org].filter(Boolean).join(", ");
    return h("section", { class: "card review-group", "aria-label": name },
      h("div", { class: "group-head" },
        h("div", {},
          h("h2", {}, g.title, g.org ? h("span", { class: "muted" }, ` · ${g.org}`) : null),
          g.dates && h("div", { class: "muted small" }, g.dates),
          g.org_unverified && h("span", { class: "tag tag-warn" }, "Company name not found in your file — add it under My facts")),
        h("div", { class: "row" },
          mergeBtn,
          h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: async (e) => {
            e.currentTarget.disabled = true;
            await api("POST", "/api/facts/confirm", { ids: g.facts.map((f) => f.id) });
            await reload(`${g.facts.length} confirmed`);
          } }, `Confirm all (${g.facts.length})`))),
      mergeSlot,
      h("ul", { class: "review-list" }, g.facts.map((f) => reviewItem(f, selected, onSelect))));
  };

  append(root, [
    journey(2),
    h("section", { class: "card page-head" },
      h("div", {},
        h("h1", {}, "Review your facts"),
        h("p", { class: "muted" }, `${data.count} waiting. Confirm what's right, fix or delete the rest. Only confirmed facts are used in your resumes.`))),
    summary,
    data.groups.map(groupCard),
  ]);
  return root;
}

/** Number of facts waiting for review, on the "My facts" tab. */
function updateNavBadge() {
  const b = $("#review-badge");
  if (!b) return;
  const n = (state.me && state.me.reviewCount) || 0;
  b.textContent = n ? String(n) : "";
  b.hidden = !n;
  b.setAttribute("aria-label", `${n} to review`);
}

// ---------------------------------------------------------------- fact bank
//
// Read-first: everything shows as plain text, grouped the way a resume is
// (each job with its own facts, then projects, certifications, other).
// "Edit" swaps one item into a small editor; Save/Cancel swap it back. A
// failed save keeps the editor open with the user's text and shows why.

/** Swap `host` between a read view and an editor. */
function editableItem(renderView, renderEditor) {
  const host = h("div", { class: "editable" });
  const showView = () => put(host, renderView(showEditor));
  const showEditor = () => { put(host, renderEditor(showView)); const f = host.querySelector("input, textarea"); if (f) f.focus(); };
  showView();
  host.edit = showEditor;
  return host;
}

/** Small inline editor shell: fields + Save / Cancel (+ optional Delete). */
function editorShell({ fields, onSave, onCancel, onDelete, saveLabel = "Save", deleteLabel = "Delete" }) {
  const st = status();
  const saveBtn = h("button", { class: "btn btn-primary btn-sm", type: "submit" }, saveLabel);
  const form = h("form", { class: "editor", onsubmit: async (e) => {
    e.preventDefault();
    saveBtn.disabled = true;
    st.clear();
    try { await onSave(st); } catch (err) { st.set("error", err.message); } finally { saveBtn.disabled = false; }
  } },
  fields,
  st,
  h("div", { class: "row editor-actions" },
    saveBtn,
    h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: onCancel }, "Cancel"),
    onDelete && h("span", { class: "grow" }),
    onDelete && h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: async () => {
      st.clear();
      try { await onDelete(st); } catch (err) { st.set("error", err.message); }
    } }, deleteLabel)));
  form.addEventListener("keydown", (e) => { if (e.key === "Escape") onCancel(); });
  return form;
}

const editBtn = (onclick, label = "Edit") => h("button", { class: "btn btn-ghost btn-sm icon-btn", type: "button", onclick, "aria-label": label }, "✎ ", label === "Edit" ? "Edit" : label);

async function Bank() {
  const bank = await api("GET", "/api/bank");
  const root = h("div", { class: "bank" });
  const reload = async (msg) => {
    await refreshMe();
    const y = window.scrollY;
    const fresh = await Bank();
    root.replaceWith(fresh);
    window.scrollTo(0, y);
    if (msg) toast(msg);
  };
  const confirmDelete = (what) => confirm(`Delete ${what}? This can't be undone.`);

  // ---- one fact
  const factItem = (f) => editableItem(
    (edit) => h("div", { class: "fact" },
      h("div", { class: "grow" },
        h("p", { class: "fact-text" }, f.text),
        factChips(f),
        isVague(f) && !f.nudge_dismissed ? numberNudge(f, reload) : null),
      editBtn(edit)),
    (done) => factForm({
      roles: bank.roles, fact: f, onSaved: reload, onCancel: done,
      onDelete: async () => { if (!confirm("Delete this fact?")) return; await api("DELETE", `/api/facts/${f.id}`); await reload("Fact deleted"); },
    }));

  // ---- "+ Add a fact" for a given kind (full form, R8)
  const addFactButton = (kind, label = "Add a fact") => {
    const slot = h("div", {});
    const close = () => put(slot, h("button", { class: "btn btn-ghost btn-sm add-btn", type: "button", onclick: open }, "+ ", label));
    const open = () => {
      put(slot, factForm({ roles: bank.roles, kind, onSaved: reload, onCancel: close }));
      const t = slot.querySelector("textarea"); if (t) t.focus();
    };
    close();
    return slot;
  };

  // Only confirmed facts live here; the rest are on the Review page.
  const confirmed = bank.facts.filter((f) => f.confidence !== "needs_review");
  const waiting = bank.facts.length - confirmed.length;
  const factsOf = (kind) => confirmed.filter((f) => f.kind === kind);
  const factList = (kind) => {
    const list = factsOf(kind);
    return h("div", { class: "fact-list" },
      list.length ? list.map(factItem) : h("p", { class: "muted small empty" }, "No facts here yet."),
      addFactButton(kind));
  };

  // ---- profile (resume header)
  const P = bank.profile;
  const usesLegacy = !P.email && !P.phone && !P.location && !P.linkedin_url && !P.portfolio_url && P.contact;
  const profile = editableItem(
    (edit) => h("div", { class: "profile-view" },
      h("div", {},
        h("div", { class: "profile-name" }, P.name || "Add your name"),
        h("div", { class: "muted" }, P.header || "Add your email, phone, location and LinkedIn — they go at the top of every resume.")),
      editBtn(edit)),
    (done) => {
      const field = (key, label, attrs = {}) => {
        const input = h("input", { type: "text", value: P[key] || "", "aria-label": label, ...attrs });
        return { input, el: h("label", { class: "field" }, h("span", { class: "label" }, label), input) };
      };
      const f = {
        name: field("name", "Full name", { autocomplete: "name", placeholder: "e.g. Alex Tan" }),
        email: field("email", "Email on your resume", { type: "email", autocomplete: "email", placeholder: state.me ? state.me.email : "you@example.com" }),
        phone: field("phone", "Phone", { type: "tel", autocomplete: "tel", placeholder: "e.g. +65 9123 4567" }),
        location: field("location", "Location", { placeholder: "e.g. Singapore" }),
        linkedin_url: field("linkedin_url", "LinkedIn", { placeholder: "linkedin.com/in/yourname" }),
        portfolio_url: field("portfolio_url", "Portfolio or website (optional)", { placeholder: "e.g. yourname.dev" }),
      };
      return editorShell({
        fields: [
          usesLegacy && h("p", { class: "muted small" }, "Your resume header currently reads: ", h("strong", {}, P.contact), ". Fill in the fields below to replace it."),
          f.name.el,
          h("div", { class: "grid2" }, f.email.el, f.phone.el, f.location.el, f.linkedin_url.el),
          f.portfolio_url.el,
          h("p", { class: "muted small" }, "Singapore resumes don't need a photo, date of birth, NRIC or marital status — leave them out."),
        ],
        onSave: async () => {
          const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.input.value]));
          await api("PUT", "/api/profile", body);
          await reload("Profile saved");
        },
        onCancel: done,
      });
    });

  // ---- a job (role) with its facts
  const roleBlock = (r) => {
    const count = factsOf(r.id).length;
    const head = editableItem(
      (edit) => h("div", { class: "group-head" },
        h("div", {},
          h("h3", {}, r.job_title, r.org ? h("span", { class: "muted" }, ` · ${r.org}`) : null),
          h("div", { class: "muted small" }, r.dates),
          r.org_unverified && h("span", { class: "tag tag-warn" }, "Add the company name")),
        editBtn(edit, "Edit job")),
      (done) => {
        const t = h("input", { type: "text", value: r.job_title, placeholder: "Job title", "aria-label": "Job title" });
        const o = h("input", { type: "text", value: r.org, placeholder: "Company", "aria-label": "Company" });
        const d = h("input", { type: "text", value: r.dates, placeholder: "e.g. Jan 2021 – Present", "aria-label": "Dates" });
        return editorShell({
          fields: [h("div", { class: "grid2" }, t, o, d)],
          onSave: async () => { await api("PUT", `/api/roles/${r.id}`, { job_title: t.value, org: o.value, dates: d.value }); await reload("Job saved"); },
          onCancel: done,
          deleteLabel: "Delete job",
          onDelete: async (st) => {
            if (count > 0) return st.set("warn", `Move or delete this job's ${count} fact${count > 1 ? "s" : ""} first.`);
            if (!confirmDelete("this job")) return;
            await api("DELETE", `/api/roles/${r.id}`);
            await reload("Job deleted");
          },
        });
      });
    return h("div", { class: "group" }, head, factList(r.id));
  };

  const addRole = (() => {
    const slot = h("div", {});
    const close = () => put(slot, h("button", { class: "btn btn-sm add-btn", type: "button", onclick: open }, "+ Add a job"));
    const open = () => {
      const t = h("input", { type: "text", placeholder: "Job title", "aria-label": "Job title" });
      const o = h("input", { type: "text", placeholder: "Company", "aria-label": "Company" });
      const d = h("input", { type: "text", placeholder: "e.g. Jan 2021 – Present", "aria-label": "Dates" });
      put(slot, editorShell({
        fields: [h("div", { class: "grid2" }, t, o, d)], saveLabel: "Add job",
        onSave: async () => { await api("POST", "/api/roles", { job_title: t.value, org: o.value, dates: d.value }); await reload("Job added"); },
        onCancel: close,
      }));
      t.focus();
    };
    close();
    return slot;
  })();

  // ---- education
  const eduItem = (e) => editableItem(
    (edit) => h("div", { class: "group-head" }, h("div", {}, h("div", { class: "strong" }, e.text), h("div", { class: "muted small" }, e.dates)), editBtn(edit)),
    (done) => {
      const t = h("input", { type: "text", value: e.text, placeholder: "Degree, School", "aria-label": "Education" });
      const d = h("input", { type: "text", value: e.dates, placeholder: "e.g. 2016 – 2020", "aria-label": "Dates" });
      return editorShell({
        fields: [h("div", { class: "grid2" }, t, d)],
        onSave: async () => { await api("PUT", `/api/education/${e.id}`, { text: t.value, dates: d.value }); await reload("Education saved"); },
        onCancel: done,
        onDelete: async () => { if (!confirmDelete("this entry")) return; await api("DELETE", `/api/education/${e.id}`); await reload("Education deleted"); },
      });
    });
  const addEdu = (() => {
    const slot = h("div", {});
    const close = () => put(slot, h("button", { class: "btn btn-ghost btn-sm add-btn", type: "button", onclick: open }, "+ Add education"));
    const open = () => {
      const t = h("input", { type: "text", placeholder: "Degree, School", "aria-label": "Education" });
      const d = h("input", { type: "text", placeholder: "e.g. 2016 – 2020", "aria-label": "Dates" });
      put(slot, editorShell({
        fields: [h("div", { class: "grid2" }, t, d)], saveLabel: "Add",
        onSave: async () => { await api("POST", "/api/education", { text: t.value, dates: d.value }); await reload("Education added"); },
        onCancel: close,
      }));
      t.focus();
    };
    close();
    return slot;
  })();

  // ---- skills as chips (× removes; type + Enter adds)
  const skillSt = status();
  const saveSkills = async (list, msg) => {
    try { await api("PUT", "/api/skills", { skills: list }); await reload(msg); } catch (err) { skillSt.set("error", err.message); }
  };
  const skillInput = h("input", { type: "text", placeholder: "Add skills — e.g. SQL, Python", "aria-label": "Add a skill" });
  const addSkills = () => {
    const add = parseSkills(skillInput.value).filter((s) => !bank.skills.includes(s));
    if (add.length) saveSkills([...bank.skills, ...add], add.length > 1 ? `${add.length} skills added` : "Skill added");
  };
  skillInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addSkills(); } });

  // ---- page
  const others = [["P", "Projects"], ["C", "Certifications"], ["G", "Other background"]];
  const strays = confirmed.filter((f) => !bank.roles.some((r) => r.id === f.kind) && !["P", "C", "G"].includes(f.kind));
  append(root, [
    h("section", { class: "card page-head" },
      h("div", {},
        h("div", { class: "row space-between" }, h("h1", {}, "My facts"), h("a", { class: "btn btn-sm", href: "#/onboarding" }, "Import a resume")),
        h("p", { class: "muted" }, `Everything the tailor is allowed to use — ${confirmed.length} fact${confirmed.length === 1 ? "" : "s"}. Every resume line must be backed by one of these.`)),
      h("div", { class: "row" },
        h("a", { class: "btn btn-primary", href: "#/interview" }, "+ Add a fact"),
        h("a", { class: "btn", href: "#/tailor" }, "Tailor a resume →"))),

    waiting > 0 && alertBox("warn", h("strong", {}, `${waiting} fact${waiting === 1 ? "" : "s"} waiting for review. `), "They won't be used until you confirm them. ", h("a", { href: "#/review" }, "Review now →")),
    strengthCard(confirmed, waiting),
    h("section", { class: "card" }, h("h2", { class: "section-label" }, "Profile"), profile),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, "Experience"),
      bank.roles.length ? bank.roles.map(roleBlock) : h("p", { class: "muted" }, "No jobs yet. Add one, or ", h("a", { href: "#/onboarding" }, "import your resume"), "."),
      addRole),

    others.map(([kind, title]) => h("section", { class: "card" }, h("h2", { class: "section-label" }, title), factList(kind))),

    strays.length > 0 && h("section", { class: "card" },
      h("h2", { class: "section-label" }, "Needs a home"),
      h("p", { class: "muted small" }, "These facts aren't linked to a job. Edit each one and choose where it belongs."),
      strays.map(factItem)),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, "Education"),
      bank.education.map(eduItem),
      addEdu),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, `Skills (${bank.skills.length})`),
      h("p", { class: "muted small" }, "The tailor can only use skills spelled exactly like this."),
      h("div", { class: "chips" },
        bank.skills.length ? bank.skills.map((s) => h("span", { class: "skill-chip" }, s,
          h("button", { type: "button", "aria-label": `Remove ${s}`, onclick: () => saveSkills(bank.skills.filter((x) => x !== s), `Removed ${s}`) }, "×")))
          : h("span", { class: "muted small" }, "No skills yet.")),
      h("div", { class: "row mt-s" }, skillInput, h("button", { class: "btn btn-sm", type: "button", onclick: addSkills }, "Add")),
      skillSt),
  ]);
  return root;
}

/** The one-time "no numbers" nudge. Never blocks saving. */
function nudgeBox(onAdd, onSave) {
  return alertBox("warn",
    h("strong", {}, "This fact has no numbers. "),
    "Facts with a metric (time saved, % improved, team size, users) are much stronger. Want to add one?",
    h("div", { class: "row mt-s" },
      h("button", { class: "btn btn-sm", type: "button", onclick: onAdd }, "Add a metric"),
      h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: onSave }, "Save without a metric")));
}

// ---------------------------------------------------------------- mini interview
async function Interview() {
  const bank = await api("GET", "/api/bank");
  const s = state.interview || (state.interview = { step: "note", note: state.interviewSeed || "", questions: [], answers: [], fact: "", flags: [], kind: bank.roles[0] ? bank.roles[0].id : "G" });
  state.interviewSeed = null;
  const steps = (n) => h("ol", { class: "stepper", "aria-label": `Step ${n} of 3` },
    ["Your note", "Questions", "Your fact"].map((label, i) => h("li", { class: i + 1 < n ? "done" : i + 1 === n ? "current" : "" }, h("span", { class: "num" }, i + 1 < n ? "✓" : String(i + 1)), label)));
  const st = status();
  const restart = () => { state.interview = null; render(); };

  if (s.step === "note") {
    const ta = h("textarea", { rows: 5, value: s.note, placeholder: "e.g. rebuilt the checkout page, way faster now, other teams copied it", "aria-label": "Rough note", oninput: (e) => { s.note = e.target.value; } });
    const btn = h("button", { class: "btn btn-primary", onclick: async () => {
      if (!s.note.trim()) return st.set("error", "Write a quick note first.");
      btn.disabled = true;
      st.busy("Thinking of questions…");
      try {
        s.questions = (await api("POST", "/api/interview/questions", { note: s.note })).questions;
        s.answers = s.questions.map(() => "");
        s.step = "questions";
        render();
      } catch (err) { btn.disabled = false; st.set("error", err.message); }
    } }, "Next");
    return h("section", { class: "card" },
      steps(1),
      h("h1", {}, "Add a fact"),
      h("p", { class: "muted" }, "Jot down something you did, however rough. You'll get 2–4 quick questions, then one polished fact written only from your words."),
      h("label", { class: "field" }, ta), btn, st);
  }

  if (s.step === "questions") {
    const btn = h("button", { class: "btn btn-primary", onclick: async () => {
      btn.disabled = true;
      st.busy("Writing your fact…");
      try {
        const res = await api("POST", "/api/interview/fact", { note: s.note, answers: s.questions.map((q, i) => ({ q: q.q, a: s.answers[i] })) });
        s.fact = res.fact;
        s.flags = res.flags;
        s.step = "fact";
        render();
      } catch (err) { btn.disabled = false; st.set("error", err.message); }
    } }, "Write my fact");
    return h("section", { class: "card" },
      steps(2),
      h("h1", {}, "A few questions"),
      h("blockquote", { class: "note" }, s.note),
      h("p", { class: "muted small" }, "Answer what you know. Leave blank anything you're unsure of — never guess a number."),
      s.questions.map((q, i) => h("label", { class: "field" },
        h("span", { class: "label" }, `${i + 1}. ${q.q}`),
        h("input", { type: "text", value: s.answers[i], placeholder: `e.g. ${q.format}`, oninput: (e) => { s.answers[i] = e.target.value; } }),
        h("span", { class: "hint" }, `Format: ${q.format}`))),
      h("div", { class: "row" }, btn, h("button", { class: "btn btn-ghost", onclick: () => { s.step = "note"; render(); } }, "Back")),
      st);
  }

  // step: fact
  const nudge = createNudge();
  const nudgeSlot = h("div", {});
  const preview = h("div", {});
  const sources = [s.note, ...s.answers];
  const ta = h("textarea", { rows: 4, value: s.fact, "aria-label": "Fact text" });
  const showFlags = () => {
    // Recompute live: flag any number the user didn't type in the note or answers.
    const flags = unsourcedNumbers(ta.value, sources);
    put(preview, ...(flags.length ? [alertBox("warn",
      h("strong", {}, "Check these numbers: "), `${flags.join(", ")} — they're not in your note or answers. You can still save.`,
      h("div", { class: "flag-preview mt-s" }, markNumbers(ta.value, flags)))] : []));
  };
  ta.addEventListener("input", () => { s.fact = ta.value; nudge.reset(); put(nudgeSlot, ); showFlags(); });
  showFlags();

  const doSave = async () => {
    put(nudgeSlot, );
    st.busy("Saving…");
    try {
      const { id } = await api("POST", "/api/facts", { text: ta.value, kind: s.kind, source: "interview" });
      await refreshMe();
      state.interview = null;
      put($("#view"), h("section", { class: "card" },
        h("h1", {}, `Saved as ${id}`), alertBox("ok", "Your fact is in the fact bank."),
        h("div", { class: "row" }, h("button", { class: "btn btn-primary", onclick: restart }, "Add another"), h("a", { class: "btn", href: "#/bank" }, "Fact bank"))));
    } catch (err) { st.set("error", err.message); } // input is kept for correction
  };

  return h("section", { class: "card" },
    steps(3),
    h("h1", {}, "Your fact"),
    h("p", { class: "muted" }, "Edit until it's exactly right. Nothing is saved until you click Save."),
    preview,
    h("label", { class: "field" }, ta, counter(ta, FACT_MAX)),
    h("label", { class: "field" }, h("span", { class: "label" }, "Which role is this from?"), kindSelect(bank.roles, s.kind, (v) => { s.kind = v; })),
    nudgeSlot,
    h("div", { class: "row" },
      h("button", { class: "btn btn-primary", onclick: () => {
        if (nudge.check(ta.value) === "save") return doSave();
        put(nudgeSlot, nudgeBox(() => { put(nudgeSlot, ); ta.focus(); }, doSave));
      } }, "Save fact"),
      h("button", { class: "btn btn-ghost", onclick: restart }, "Start over")),
    st);
}

// ---------------------------------------------------------------- tailor
async function Tailor(postingId) {
  await refreshMe();
  // From a tracker card (Phase 3): the job's saved ad, so the resume joins the same card.
  const tracked = postingId ? await api("GET", `/api/postings/${encodeURIComponent(postingId)}`).catch(() => null) : null;
  if (tracked) state.job = tracked.raw_text;
  const u = state.me.usage.tailor;
  const left = Math.max(0, u.limit - u.used);
  const facts = state.me.factCount;
  const st = status();
  const linkSt = status();
  const ta = h("textarea", { rows: 12, class: "resume-text", value: state.job, placeholder: "Paste the full job ad here: title, responsibilities and requirements…", "aria-label": "Job description", oninput: (e) => { state.job = e.target.value; } });
  const title = h("input", { type: "text", "aria-label": "Job title (optional)", placeholder: "Job title (optional)", maxlength: 120, value: tracked ? tracked.title : "" });
  const company = h("input", { type: "text", "aria-label": "Company (optional)", placeholder: "Company (optional)", maxlength: 120, value: tracked ? tracked.company : "" });
  const link = h("input", { type: "url", inputmode: "url", "aria-label": "Job ad link", placeholder: "https://www.mycareersfuture.gov.sg/job/…" });
  let fromUrl = "";
  const readBtn = h("button", { class: "btn", type: "button", onclick: async () => {
    if (!link.value.trim()) return linkSt.set("error", "Paste a link first.");
    readBtn.disabled = true;
    linkSt.busy("Reading the job ad…");
    try {
      const r = await api("POST", "/api/job-link", { url: link.value.trim() });
      ta.value = r.text; state.job = r.text; fromUrl = link.value.trim();
      if (r.title && !title.value) title.value = r.title;
      if (r.company && !company.value) company.value = r.company;
      linkSt.set("ok", "Got it. Check the text below, then tailor.");
    } catch (err) { linkSt.set("error", err.message); } finally { readBtn.disabled = false; }
  } }, "Read job");

  const stages = ["Reading the job ad…", "Choosing your facts…", "Writing tailored lines…", "Checking every line against your facts…"];
  const btn = h("button", { class: "btn btn-primary btn-lg", disabled: left === 0 || !facts, onclick: async () => {
    if (!ta.value.trim()) return st.set("error", "Paste a job description first.");
    if (ta.value.length > MAX_JOB) return st.set("error", `Job description is too long (max ${MAX_JOB.toLocaleString()} characters).`);
    btn.disabled = true;
    let n = 0;
    st.busy(stages[0]);
    const timer = setInterval(() => { n = Math.min(n + 1, stages.length - 1); st.busy(stages[n]); }, 4000);
    try {
      const v = await api("POST", "/api/resumes", { jobDescription: ta.value, title: title.value, company: company.value, url: fromUrl || undefined, posting_id: tracked ? tracked.id : undefined, jd_source: fromUrl ? "url" : "paste" });
      state.job = "";
      go(`resume/${v.resume.id}`);
    } catch (err) { btn.disabled = false; st.set("error", err.message); } finally { clearInterval(timer); }
  } }, "Tailor my resume");

  const saved = await api("GET", "/api/resumes").catch(() => ({ resumes: [] }));
  const list = h("ul", { class: "saved-list" }, saved.resumes.map((r) => {
    const li = h("li", {},
      h("a", { href: `#/resume/${r.id}` }, h("strong", {}, r.title || "Untitled job"), r.company ? ` at ${r.company}` : ""),
      h("span", { class: "muted small" }, [r.match_score !== null ? `Match ${r.match_score}` : "", r.sourced_pct !== null ? `${r.sourced_pct}% sourced` : "", new Date(r.created_at).toLocaleDateString()].filter(Boolean).join(" · ")),
      h("button", { class: "btn btn-ghost btn-sm", type: "button", "aria-label": `Delete resume for ${r.title || "this job"}`, onclick: async () => {
        if (!confirm("Delete this tailored resume?")) return;
        try { await api("DELETE", `/api/resumes/${r.id}`); li.remove(); toast("Deleted"); } catch (err) { toast(err.message); }
      } }, "Delete"));
    return li;
  }));

  return h("div", {},
    h("section", { class: "card" },
      h("h1", {}, "Tailor to a job"),
      tracked && alertBox("ok", `Tailoring for the job on your tracker: ${[tracked.title, tracked.company].filter(Boolean).join(" at ")}. The resume will be linked to that card.`),
      h("ol", { class: "how-steps" },
        h("li", {}, h("strong", {}, "Paste a job ad or its link")),
        h("li", {}, h("strong", {}, "AI matches it to your facts")),
        h("li", {}, h("strong", {}, "Every line is checked"), h("span", { class: "muted small" }, ": anything not backed by your facts is flagged for you to fix or approve"))),
      !facts
        ? (state.me.reviewCount
          ? alertBox("warn", "Confirm your imported facts first; only confirmed facts are used. ", h("a", { href: "#/review" }, "Review them"))
          : alertBox("warn", "You don't have any facts yet. ", h("a", { href: "#/onboarding" }, "Import your resume"), " first. It takes a minute."))
        : h("p", { class: "muted small" }, `Using your ${facts} confirmed fact${facts === 1 ? "" : "s"}. `, h("a", { href: "#/bank" }, "See them")),
      state.me.reviewCount > 0 && alertBox("warn", `${state.me.reviewCount} fact${state.me.reviewCount === 1 ? " still needs" : "s still need"} review and won't be used until you confirm ${state.me.reviewCount === 1 ? "it" : "them"}. `, h("a", { href: "#/review" }, "Review now")),
      h("div", { class: "field" },
        h("span", { class: "label" }, "Have a link? We can read MyCareersFuture and most company career pages."),
        h("div", { class: "row link-row" }, link, readBtn), linkSt),
      h("label", { class: "field" }, ta, counter(ta, MAX_JOB)),
      h("div", { class: "row two-inputs" }, title, company),
      h("div", { class: "row" }, btn,
        h("span", { class: `muted small ${left === 0 ? "text-bad" : ""}` },
          left === 0 ? `You've used all ${u.limit} tailors for today. They reset at midnight UTC.` : `${left} of ${u.limit} tailors left today`)),
      st),
    saved.resumes.length > 0 && h("section", { class: "card" }, h("h2", { class: "section-label" }, "Your tailored resumes"), list));
}

// ---------------------------------------------------------------- resume (Phase 2c/2d)

const LINE_REASON = {
  "no source": () => "This line isn't backed by any of your facts.",
  "mixed context": (d) => (d === "wrong section" ? "This fact is from a different job or section." : "This line mixes facts from two different employers."),
  "number not in source": (d) => `The number “${d}” isn't in the fact this line uses.`,
  "date mismatch": (d) => `The year ${d} is outside the dates of the job this line is about.`,
  "unsupported term": (d) => `“${d}” isn't in the facts this line uses.`,
  "unexpected content": () => "This line has something unexpected in it (a link, copied instructions, or it's too long).",
};
const lineProblem = (l) => (l.status === "stale"
  ? "A fact this line uses has changed since it was checked. Press Re-check."
  : l.status === "user_override" ? "You chose to keep this line as written. It doesn't count as sourced."
    : l.status === "flagged" ? (LINE_REASON[l.flag_reason] || (() => "This line needs attention."))(l.flag_detail) : "");

const SECTION_FACT = (section, f) => (section.startsWith("role:") ? f.kind === section.slice(5) : section === "projects" ? f.kind === "P" : section === "certifications" ? f.kind === "C" : true);

async function ResumePage(id) {
  if (!id) { go("tailor"); return h("div", {}); }
  let v = await api("GET", `/api/resumes/${encodeURIComponent(id)}`);
  const bank = await api("GET", "/api/bank");
  const confirmed = bank.facts.filter((f) => f.confidence === "confirmed");
  const factById = new Map(confirmed.map((f) => [f.id, f]));
  const root = h("div", {});
  let open = null;      // line whose panel is open
  let mode = null;      // "edit" | "link" | "report" for the open line
  let gapForm = null;   // requirement whose add-fact form is open
  let template = v.resume.template;
  let factsAdded = 0;
  const url = (p = "") => `/api/resumes/${encodeURIComponent(v.resume.id)}${p}`;

  const act = async (fn, msg) => {
    try { const next = await fn(); if (next) v = next; draw(); if (msg) toast(msg); } catch (err) { toast(err.message); }
  };

  function linePanel(l, sectionLines) {
    const st = status();
    const backed = l.fact_ids.map((fid) => v.facts[fid]).filter(Boolean);
    const i = sectionLines.indexOf(l);
    const move = (d) => act(async () => {
      const ids = sectionLines.map((x) => x.id);
      [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
      return api("PUT", url("/order"), { section: l.section, line_ids: ids });
    });
    const body = [
      h("div", { class: "backed" }, h("strong", {}, "Backed by:"),
        backed.length
          ? h("ul", {}, backed.map((f) => h("li", {}, f.text, " ", h("a", { href: "#/bank", class: "small" }, "Edit fact"))))
          : h("p", { class: "muted small" }, "No fact yet. Link one, edit the line, or remove it.")),
    ];
    if (mode === "edit") {
      const ta = h("textarea", { rows: 3, value: l.text, "aria-label": "Edit line" });
      body.push(h("div", { class: "field" }, ta, counter(ta, 400)), h("div", { class: "row" },
        h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: () => { mode = null; act(() => api("PUT", url(`/lines/${l.id}`), { text: ta.value }), "Saved and checked"); } }, "Save"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = null; draw(); } }, "Cancel")));
    } else if (mode === "link") {
      const options = confirmed.filter((f) => SECTION_FACT(l.section, f));
      const sel = h("select", { "aria-label": "Fact to link" }, options.map((f) => h("option", { value: f.id }, f.text.slice(0, 90))));
      body.push(options.length
        ? h("div", { class: "row" }, sel, h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: () => { mode = null; act(() => api("PUT", url(`/lines/${l.id}`), { fact_ids: [sel.value] }), "Linked and checked"); } }, "Link"),
          h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = null; draw(); } }, "Cancel"))
        : h("p", { class: "muted small" }, "You have no confirmed facts that fit here. ", h("a", { href: "#/interview" }, "Add one")));
    } else if (mode === "report") {
      const ta = h("textarea", { rows: 2, "aria-label": "What's wrong with this line?", placeholder: "What's wrong? (optional)" });
      body.push(ta, h("div", { class: "row" },
        h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: async () => {
          try {
            await api("POST", "/api/feedback", { type: "wrong_content", message: ta.value.trim() || "Reported from the resume page", resume_line_id: l.id, page_url: location.href });
            mode = null; draw(); toast("Thanks, we'll look into it.");
          } catch (err) { st.set("error", err.message); }
        } }, "Send report"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = null; draw(); } }, "Cancel")), st);
    } else {
      body.push(h("div", { class: "line-actions" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => { mode = "edit"; draw(); } }, "Edit"),
        h("button", { class: "btn btn-sm", type: "button", onclick: () => { mode = "link"; draw(); } }, "Link a fact"),
        l.fact_ids.length > 0 && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("PUT", url(`/lines/${l.id}`), { use_original: true }), "Using your wording") }, "Use my original wording"),
        (l.status === "flagged" || l.status === "stale") && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", url(`/lines/${l.id}/override`), {}), "Kept as written") }, "Keep it anyway"),
        i > 0 && h("button", { class: "btn btn-ghost btn-sm", type: "button", "aria-label": "Move line up", onclick: () => move(-1) }, "↑ Up"),
        i < sectionLines.length - 1 && h("button", { class: "btn btn-ghost btn-sm", type: "button", "aria-label": "Move line down", onclick: () => move(1) }, "↓ Down"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { open = null; act(() => api("DELETE", url(`/lines/${l.id}`)), "Line removed"); } }, "Remove"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = "report"; draw(); } }, "Report this line")));
    }
    return h("div", { class: "line-panel", id: `panel-${l.id}` }, body);
  }

  function lineEl(l, sectionLines, tag = "li") {
    const isOpen = open === l.id;
    const problem = lineProblem(l);
    return h(tag, { class: `line line-${l.status}${l.kind === "boilerplate" ? " line-plain" : ""}` },
      h("button", { class: "line-btn", type: "button", "aria-expanded": String(isOpen), "aria-controls": `panel-${l.id}`,
        onclick: () => { open = isOpen ? null : l.id; mode = null; draw(); } },
        h("span", { class: "line-text" }, l.text),
        problem && h("span", { class: `line-note ${l.status === "user_override" ? "muted" : ""}` }, problem)),
      isOpen && linePanel(l, sectionLines));
  }

  function addLineControl(section) {
    const used = new Set(v.lines.flatMap((l) => l.fact_ids));
    const options = confirmed.filter((f) => SECTION_FACT(section, f) && !used.has(f.id));
    if (!options.length) return null;
    const sel = h("select", { "aria-label": "Fact to add" }, options.map((f) => h("option", { value: f.id }, f.text.slice(0, 90))));
    return h("details", { class: "add-line" }, h("summary", {}, "+ Add a line from your facts"),
      h("div", { class: "row" }, sel, h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", url("/lines"), { section, fact_id: sel.value }), "Line added") }, "Add")));
  }

  function skillsEditor() {
    const groups = v.resume.skills.map((g) => ({ group: g.group, items: [...g.items] }));
    const save = () => act(() => api("PUT", url("/skills"), { groups: groups.filter((g) => g.items.length) }));
    if (!groups.length) return null;
    return [h("h3", {}, "Skills"), groups.map((g, gi) => h("p", { class: "skills-line" },
      g.group && g.group !== "Skills" && h("strong", {}, `${g.group}: `),
      g.items.map((s, si) => h("span", { class: "skill-chip" }, s,
        si > 0 && h("button", { type: "button", "aria-label": `Move ${s} earlier`, onclick: () => { [g.items[si - 1], g.items[si]] = [g.items[si], g.items[si - 1]]; save(); } }, "←"),
        h("button", { type: "button", "aria-label": `Remove ${s}`, onclick: () => { g.items.splice(si, 1); save(); } }, "×"))),
      gi === 0 && null))];
  }

  function resumeArticle() {
    const sec = (s) => v.lines.filter((l) => l.section === s);
    const summary = sec("summary");
    return h("article", { class: `resume tpl-${template}`, "aria-label": "Tailored resume" },
      h("header", {}, h("h2", { class: "r-name" }, v.header.name || "Your name"), h("p", { class: "r-contact" }, v.header.contact)),
      [h("h3", {}, "Summary"), h("ul", { class: "plain" }, summary.map((l) => lineEl(l, summary))), addLineControl("summary")],
      v.roles.length > 0 && [h("h3", {}, "Experience"), v.roles.map((r) => {
        const ls = sec(`role:${r.id}`);
        return h("div", { class: "r-role" },
          h("div", { class: "r-head" }, h("strong", {}, [r.job_title, r.org].filter(Boolean).join(", ") || r.title), h("span", {}, r.dates)),
          h("ul", {}, ls.map((l) => lineEl(l, ls))), addLineControl(`role:${r.id}`));
      })],
      ["projects", "certifications"].map((s) => {
        const ls = sec(s);
        const add = addLineControl(s);
        if (!ls.length && !add) return null;
        return [h("h3", {}, s === "projects" ? "Projects" : "Certifications"), h("ul", {}, ls.map((l) => lineEl(l, ls))), add];
      }),
      v.education.length > 0 && [h("h3", {}, "Education"), v.education.map((e) => h("div", { class: "r-head" }, h("span", {}, e.text), h("span", {}, e.dates)))],
      skillsEditor());
  }

  /** "Already have a fact that shows X?": likely facts first, any confirmed fact on request. */
  function existingFactPicker(need) {
    const words = (t) => new Set((String(t).toLowerCase().match(/[a-z0-9+#]+/g) || []).filter((w) => w.length > 2));
    const needWords = words(need);
    const roleTitle = new Map(bank.roles.map((r) => [r.id, `${r.job_title || ""} ${r.org || ""} ${r.title || ""}`]));
    const score = (f) => [...words(`${f.text} ${(f.skills || []).join(" ")} ${roleTitle.get(f.kind) || ""}`)].filter((w) => needWords.has(w)).length;
    const likely = confirmed.map((f) => ({ f, s: score(f) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5).map((x) => x.f);
    const tag = (f) => act(async () => {
      const skills = [...new Set([...(f.skills || []), need])];
      await api("PUT", `/api/facts/${f.id}`, { skills });
      f.skills = skills;
      gapForm = null;
      return api("POST", url("/recheck"), {}); // the tagged fact's version changed: re-check lines that use it
    }, `Tagged. That fact now shows ${need}.`);
    const row = (f) => h("li", {}, h("span", {}, f.text),
      h("button", { class: "btn btn-sm", type: "button", "aria-label": `This shows ${need}: ${f.text.slice(0, 60)}`, onclick: () => tag(f) }, "This shows it"));
    const others = confirmed.filter((f) => !likely.includes(f));
    const sel = h("select", { "aria-label": `Another fact that shows ${need}` }, others.map((f) => h("option", { value: f.id }, f.text.slice(0, 90))));
    return h("div", { class: "fact-picker" },
      h("p", { class: "small" }, h("strong", {}, `Already have a fact that shows ${need}?`)),
      likely.length > 0 && h("ul", { class: "pick-list" }, likely.map(row)),
      others.length > 0 && h("details", {}, h("summary", { class: "small" }, likely.length ? "Pick a different fact" : "Pick one of your facts"),
        h("div", { class: "row" }, sel, h("button", { class: "btn btn-sm", type: "button", onclick: () => tag(others.find((f) => f.id === sel.value)) }, "This shows it"))));
  }

  function matchPanel() {
    const det = v.resume.match_detail || {};
    const cats = det.categories;
    if (!cats) return null;
    const names = { must: "Must-have skills", responsibilities: "Responsibilities", nice: "Nice to have" };
    const known = new Set((v.posting.known_gaps || []).map((g) => g.toLowerCase()));
    const missingItem = (m, category) => {
      const isKnown = m.known_gap || known.has(m.need.toLowerCase());
      if (isKnown) return h("li", { class: "req req-gap" }, h("span", { class: "status s-gap" }, "Known gap"), h("div", { class: "req-body" }, m.need));
      const body = h("div", { class: "req-body" }, h("div", { class: "req-need" }, m.need));
      if (gapForm === m.need) {
        // Skills: first offer facts the user already has. They decide whether a fact shows the skill;
        // choosing one adds the skill as a tag on that fact (their own statement, like adding a fact).
        if (category !== "responsibilities" && confirmed.length) body.append(existingFactPicker(m.need));
        body.append(h("p", { class: "muted small" }, confirmed.length && category !== "responsibilities"
          ? `Or describe a new time you used ${m.need}. Numbers help.`
          : `Describe one real time you used ${m.need}. Numbers help.`),
          factForm({ roles: bank.roles, kind: bank.roles[0] ? bank.roles[0].id : "G", preset: { skills: [m.need], source: "gap_prompt" },
            onSaved: async () => { gapForm = null; factsAdded++; const b = await api("GET", "/api/bank"); for (const f of b.facts) if (f.confidence === "confirmed" && !factById.has(f.id)) { confirmed.push(f); factById.set(f.id, f); } draw(); toast("Fact added. Regenerate to use it."); },
            onCancel: () => { gapForm = null; draw(); } }));
      } else {
        body.append(h("div", { class: "gap-ask" }, h("span", { class: "small" }, `Do you have real experience with ${m.need}?`),
          h("button", { class: "btn btn-sm", type: "button", onclick: () => { gapForm = m.need; draw(); } }, "Yes, I have"),
          h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => act(async () => {
            const r = await api("POST", `/api/postings/${v.posting.id}/gaps`, { term: m.need });
            v.posting.known_gaps = r.known_gaps;
            return null;
          }, "Marked as a gap. It won't be added.") }, "No")));
      }
      return h("li", { class: "req req-gap" }, h("span", { class: "status s-gap" }, "Missing"), body);
    };
    return h("section", { class: "card" },
      h("h2", {}, "What the job asks for"),
      h("p", { class: "muted small" }, "Matched means your confirmed facts show it. We never add a keyword you don't have a fact for."),
      Object.entries(names).map(([k, label]) => {
        const c = cats[k];
        if (!c || (!c.matched.length && !c.missing.length)) return null;
        return [h("h3", { class: "section-label" }, `${label} (${c.matched.length} of ${c.matched.length + c.missing.length})`),
          h("ul", { class: "req-list" },
            c.matched.map((m) => h("li", { class: "req req-match" }, h("span", { class: "status s-match" }, "Matched"), h("div", { class: "req-body" }, m))),
            c.missing.map((m) => missingItem(m, k)))];
      }),
      factsAdded > 0 && h("div", { class: "row mt" }, h("button", { class: "btn btn-primary", type: "button", onclick: regenerate }, "Regenerate with my new facts")));
  }

  async function regenerate() {
    if (!confirm("Write a new version of this resume? This uses one of today's tailors.")) return;
    toast("Writing a new version…");
    try { const nv = await api("POST", url("/regenerate"), {}); go(`resume/${nv.resume.id}`); } catch (err) { toast(err.message); }
  }

  async function download(format) {
    try {
      const ex = await api("POST", url("/export"), { format, template });
      const mod = await import("./export.js");
      if (format === "pdf") {
        const r = await mod.buildPdf(ex, template);
        if (r.replaced > 0 && !confirm(`${r.replaced} character(s) can't be shown in the PDF and will appear as "?". The Word download keeps them. Download the PDF anyway?`)) return;
        downloadBlob(r.blob, r.name);
      } else {
        const r = await mod.buildDocx(ex, template);
        downloadBlob(r.blob, r.name);
      }
      toast("Downloaded");
    } catch (err) {
      if (err.status === 409) { const fresh = await api("GET", url()).catch(() => null); if (fresh) { v = fresh; draw(); } }
      toast(err.message);
    }
  }

  function draw() {
    const stale = v.lines.some((l) => l.status === "stale");
    const blocked = v.attention > 0;
    const tplSel = h("select", { "aria-label": "Layout", onchange: (e) => { template = e.target.value; draw(); } },
      [["classic", "Classic"], ["compact", "Compact"]].map(([val, label]) => h("option", { value: val, selected: template === val }, label)));
    put(root, 
      h("div", { class: "row back-row" }, h("a", { class: "btn btn-ghost btn-sm", href: "#/tailor" }, "← Tailor another job")),
      h("section", { class: "card score-card" },
        h("div", { class: "score-wrap" },
          h("div", { class: `score ${v.resume.match_score === null ? "na" : ""}`, role: "img", "aria-label": `Job match ${formatScore(v.resume.match_score)}` }, formatScore(v.resume.match_score)),
          h("span", { class: "score-label" }, "job match")),
        h("div", {},
          h("h1", {}, v.posting.title ? `${v.posting.title}${v.posting.company ? ` at ${v.posting.company}` : ""}` : "Your tailored resume"),
          h("p", { class: "small" },
            v.badge ? h("span", { class: "badge-sourced" }, "✓ 100% sourced") : h("span", { class: "muted" }, `${v.resume.sourced_pct ?? 0}% of lines backed by your facts`),
            v.badge ? h("span", { class: "muted" }, " Every line is backed by your facts.") : null),
          h("p", { class: "muted small" }, v.resume.match_score === null
            ? "No requirements were found in this job ad, so there's no match score."
            : `Job match: how much of what this job asks for your confirmed facts cover (must-have skills count most). See "What the job asks for" below to add facts for what's missing.`),
          h("p", { class: "muted small" }, "Tap any line to see the facts behind it, edit it, or move it."))),
      blocked && alertBox("warn", h("strong", {}, `${v.attention} line${v.attention === 1 ? " needs" : "s need"} attention.`),
        " Fix, link a fact, remove, or keep each one before downloading.",
        stale && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", url("/recheck"), {}), "Re-checked") }, "Re-check")),
      h("section", { class: "card" }, resumeArticle()),
      matchPanel(),
      h("section", { class: "card" },
        h("div", { class: "row" },
          h("button", { class: "btn", type: "button", onclick: regenerate }, "Regenerate"),
          h("button", { class: "btn btn-ghost", type: "button", onclick: async () => {
            if (!confirm("Delete this tailored resume?")) return;
            try { await api("DELETE", url()); toast("Deleted"); go("tailor"); } catch (err) { toast(err.message); }
          } }, "Delete this resume"))),
      v.posting && h("section", { class: "card" },
        h("h2", {}, "Cover letter"),
        h("p", { class: "muted small" }, "Write a cover letter for this job from the same facts. Every sentence is checked too."),
        h("a", { class: "btn", href: `#/cover-letter/new?posting=${encodeURIComponent(v.posting.id)}&resume=${encodeURIComponent(v.resume.id)}` }, "Write a cover letter")),
      h("div", { class: "export-bar", role: "region", "aria-label": "Download" },
        h("label", { class: "field-inline" }, h("span", {}, "Layout"), tplSel),
        blocked
          ? h("span", { class: "export-blocked" }, `${v.attention} line${v.attention === 1 ? " needs" : "s need"} attention`)
          : null,
        h("button", { class: "btn btn-primary", type: "button", disabled: blocked, onclick: () => download("pdf") }, "Download PDF"),
        h("button", { class: "btn", type: "button", disabled: blocked, onclick: () => download("docx") }, "Download Word")));
  }
  draw();
  return root;
}

function downloadBlob(blob, name) {
  const href = URL.createObjectURL(blob);
  const a = h("a", { href, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

// ---------------------------------------------------------------- cover letters (Phase 4)

const TONE_LABEL = { concise: "Concise", warm: "Warm", formal: "Formal" };
const LENGTH_LABEL = { short: "Short (about 150 words)", standard: "Standard (about 250 words)" };

/** Tone and length choices as two button groups. Returns { el, value() }. */
function letterOptions(initial = { tone: "concise", length: "standard" }) {
  const pick = { ...initial };
  const group = (label, key, choices) => {
    const wrap = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
    const drawGroup = () => put(wrap, Object.entries(choices).map(([val, text]) => h("button", {
      class: `btn btn-sm${pick[key] === val ? " btn-primary" : ""}`, type: "button", role: "radio", "aria-checked": String(pick[key] === val),
      onclick: () => { pick[key] = val; drawGroup(); } }, text)));
    drawGroup();
    return h("div", { class: "field" }, h("span", { class: "label" }, label), wrap);
  };
  return { el: h("div", {}, group("Tone", "tone", TONE_LABEL), group("Length", "length", LENGTH_LABEL)), value: () => ({ ...pick }) };
}

async function CoverLetterPage(param) {
  if (param === "new") return newCoverLetter();
  if (!param) { go("tracker"); return h("div", {}); }
  let v = await api("GET", `/api/cover-letters/${encodeURIComponent(param)}`);
  const bank = await api("GET", "/api/bank");
  const confirmed = bank.facts.filter((f) => f.confidence === "confirmed");
  const root = h("div", {});
  let open = null, mode = null, editingGreeting = false;
  const url = (p = "") => `/api/cover-letters/${encodeURIComponent(v.letter.id)}${p}`;
  const act = async (fn, msg) => {
    try { const next = await fn(); if (next) v = next; draw(); if (msg) toast(msg); } catch (err) { toast(err.message); }
  };

  function linePanel(l) {
    const backed = l.fact_ids.map((fid) => v.facts[fid]).filter(Boolean);
    const body = [h("div", { class: "backed" }, h("strong", {}, "Backed by:"),
      backed.length ? h("ul", {}, backed.map((f) => h("li", {}, f.text, " ", h("a", { href: "#/bank", class: "small" }, "Edit fact"))))
        : h("p", { class: "muted small" }, l.kind === "boilerplate" ? "A general sentence: no facts needed, as long as it makes no claims." : "No fact yet. Link one, edit the sentence, or remove it."))];
    if (mode === "edit") {
      const ta = h("textarea", { rows: 3, value: l.text, "aria-label": "Edit sentence" });
      body.push(h("div", { class: "field" }, ta, counter(ta, 400)), h("div", { class: "row" },
        h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: () => { mode = null; act(() => api("PUT", url(`/lines/${l.id}`), { text: ta.value }), "Saved and checked"); } }, "Save"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = null; draw(); } }, "Cancel")));
    } else if (mode === "link") {
      const sel = h("select", { "aria-label": "Fact to link" }, confirmed.map((f) => h("option", { value: f.id }, f.text.slice(0, 90))));
      body.push(confirmed.length
        ? h("div", { class: "row" }, sel, h("button", { class: "btn btn-primary btn-sm", type: "button", onclick: () => { mode = null; act(() => api("PUT", url(`/lines/${l.id}`), { fact_ids: [sel.value] }), "Linked and checked"); } }, "Link"),
          h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { mode = null; draw(); } }, "Cancel"))
        : h("p", { class: "muted small" }, "You have no confirmed facts yet."));
    } else {
      body.push(h("div", { class: "line-actions" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => { mode = "edit"; draw(); } }, "Edit"),
        h("button", { class: "btn btn-sm", type: "button", onclick: () => { mode = "link"; draw(); } }, "Link a fact"),
        l.fact_ids.length > 0 && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("PUT", url(`/lines/${l.id}`), { use_original: true }), "Using your wording") }, "Use my original wording"),
        (l.status === "flagged" || l.status === "stale") && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", url(`/lines/${l.id}/override`), {}), "Kept as written") }, "Keep it anyway"),
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { open = null; act(() => api("DELETE", url(`/lines/${l.id}`)), "Sentence removed"); } }, "Remove")));
    }
    return h("div", { class: "line-panel", id: `panel-${l.id}` }, body);
  }

  function lineEl(l) {
    const isOpen = open === l.id;
    const problem = lineProblem(l);
    return h("li", { class: `line line-${l.status}${l.kind === "boilerplate" ? " line-plain" : ""}` },
      h("button", { class: "line-btn", type: "button", "aria-expanded": String(isOpen), "aria-controls": `panel-${l.id}`,
        onclick: () => { open = isOpen ? null : l.id; mode = null; draw(); } },
        h("span", { class: "line-text" }, l.text),
        problem && h("span", { class: `line-note ${l.status === "user_override" ? "muted" : ""}` }, problem)),
      isOpen && linePanel(l));
  }

  function greetingEl() {
    if (!editingGreeting) {
      return h("p", { class: "cl-greeting" }, v.letter.greeting, " ",
        h("button", { class: "link-btn small", type: "button", onclick: () => { editingGreeting = true; draw(); } }, "Edit greeting"));
    }
    const input = h("input", { type: "text", value: v.letter.greeting, maxlength: 60, "aria-label": "Greeting" });
    return h("div", { class: "row" }, input,
      h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => { editingGreeting = false; act(() => api("PUT", url(), { greeting: input.value }), "Greeting saved"); } }, "Save"),
      h("button", { class: "btn btn-sm btn-ghost", type: "button", onclick: () => { editingGreeting = false; draw(); } }, "Cancel"));
  }

  async function takeAway(format) {
    try {
      const ex = await api("POST", url("/export"), { format });
      const mod = await import("./export.js");
      if (format === "copy") {
        const text = mod.coverLetterText(ex);
        try { await navigator.clipboard.writeText(text); toast("Copied. Paste it into your email or the job form."); }
        catch {
          const ta = h("textarea", { rows: 12, readonly: true, "aria-label": "Cover letter text" }, text);
          put(copyBox, h("p", { class: "small" }, "Your browser didn't allow copying. Select the text below and copy it:"), ta);
          ta.select();
        }
      } else if (format === "pdf") {
        const r = await mod.buildCoverLetterPdf(ex);
        if (r.replaced > 0 && !confirm(`${r.replaced} character(s) can't be shown in the PDF and will appear as "?". The Word download keeps them. Download the PDF anyway?`)) return;
        downloadBlob(r.blob, r.name);
        toast("Downloaded");
      } else {
        const r = await mod.buildCoverLetterDocx(ex);
        downloadBlob(r.blob, r.name);
        toast("Downloaded");
      }
    } catch (err) {
      if (err.status === 409) { const fresh = await api("GET", url()).catch(() => null); if (fresh) { v = fresh; draw(); } }
      toast(err.message);
    }
  }
  const copyBox = h("div", { class: "copy-box" });

  function draw() {
    const paras = [...new Set(v.lines.map((l) => l.section))].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
    const blocked = v.attention > 0;
    const stale = v.lines.some((l) => l.status === "stale");
    const regen = letterOptions({ tone: v.letter.tone, length: v.letter.length });
    put(root,
      h("div", { class: "row back-row" },
        v.letter.resume_id ? h("a", { class: "btn btn-ghost btn-sm", href: `#/resume/${v.letter.resume_id}` }, "← Back to the resume")
          : h("a", { class: "btn btn-ghost btn-sm", href: "#/tracker" }, "← Back to the tracker")),
      h("section", { class: "card" },
        h("h1", {}, `Cover letter: ${v.posting.title || "job"}${v.posting.company ? ` at ${v.posting.company}` : ""}`),
        h("p", { class: "small" }, v.letter.sourced_pct === 100 ? h("span", { class: "badge-sourced" }, "✓ 100% sourced")
          : h("span", { class: "muted" }, `${v.letter.sourced_pct ?? 0}% of claims backed by your facts`),
          h("span", { class: "muted" }, ` · ${TONE_LABEL[v.letter.tone]}, ${v.letter.length}`)),
        h("p", { class: "muted small" }, "Every sentence that states something about you is checked against your facts. General sentences (why you're applying, the close) can't make claims, but read every line before you send it. Tap a sentence to see the facts behind it or change it.")),
      blocked && alertBox("warn", h("strong", {}, `${v.attention} sentence${v.attention === 1 ? " needs" : "s need"} attention.`),
        " Fix, link a fact, remove, or keep each one before downloading or copying.",
        stale && h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", url("/recheck"), {}), "Re-checked") }, "Re-check")),
      h("section", { class: "card" },
        h("article", { class: "cover-letter", "aria-label": "Cover letter" },
          h("header", {}, h("h2", { class: "r-name" }, v.header.name || "Your name"), h("p", { class: "r-contact" }, v.header.contact)),
          h("p", { class: "muted small" }, new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })),
          greetingEl(),
          paras.map((p) => h("ul", { class: "plain cl-para" }, v.lines.filter((l) => l.section === p).map(lineEl))),
          h("p", {}, v.letter.tone === "formal" ? "Yours sincerely," : "Best regards,"),
          h("p", {}, v.header.name))),
      h("section", { class: "card" },
        h("details", {}, h("summary", {}, "Write it again with a different tone or length"),
          regen.el,
          h("p", { class: "muted small" }, "Uses one of today's cover letters. This letter is kept."),
          h("button", { class: "btn", type: "button", onclick: async (e) => {
            e.target.disabled = true; toast("Writing a new version…");
            try { const nv = await api("POST", url("/regenerate"), regen.value()); go(`cover-letter/${nv.letter.id}`); }
            catch (err) { toast(err.message); e.target.disabled = false; }
          } }, "Write a new version")),
        h("div", { class: "row mt" }, h("button", { class: "btn btn-ghost", type: "button", onclick: async () => {
          if (!confirm("Delete this cover letter?")) return;
          try { await api("DELETE", url()); toast("Deleted"); go("tracker"); } catch (err) { toast(err.message); }
        } }, "Delete this cover letter"))),
      copyBox,
      h("div", { class: "export-bar", role: "region", "aria-label": "Download" },
        blocked && h("span", { class: "export-blocked" }, `${v.attention} sentence${v.attention === 1 ? " needs" : "s need"} attention`),
        h("button", { class: "btn btn-primary", type: "button", disabled: blocked, onclick: () => takeAway("pdf") }, "Download PDF"),
        h("button", { class: "btn", type: "button", disabled: blocked, onclick: () => takeAway("docx") }, "Download Word"),
        h("button", { class: "btn", type: "button", disabled: blocked, onclick: () => takeAway("copy") }, "Copy text")));
  }
  draw();
  return root;
}

/** #/cover-letter/new?posting=<id>&resume=<id>: choose tone and length, then write. */
async function newCoverLetter() {
  const q = hashQuery();
  const postingId = q.get("posting");
  if (!postingId) { go("tracker"); return h("div", {}); }
  const posting = await api("GET", `/api/postings/${encodeURIComponent(postingId)}`);
  const opts = letterOptions();
  const st = status();
  const use = state.me && state.me.usage && state.me.usage.cover_letter;
  const left = use ? Math.max(0, use.limit - use.used) : null;
  const btn = h("button", { class: "btn btn-primary btn-lg", type: "button", onclick: async () => {
    btn.disabled = true;
    st.busy("Writing your cover letter from your facts… about 20 seconds.");
    try {
      const v = await api("POST", "/api/cover-letters", { posting_id: postingId, resume_id: q.get("resume") || undefined, ...opts.value() });
      if (state.me && state.me.usage && state.me.usage.cover_letter) state.me.usage.cover_letter.used++;
      go(`cover-letter/${v.letter.id}`);
    } catch (err) { st.set("error", err.message); btn.disabled = false; }
  } }, "Write my cover letter");
  return h("section", { class: "card" },
    h("h1", {}, "Write a cover letter"),
    h("p", {}, `For ${posting.title || "this job"}${posting.company ? ` at ${posting.company}` : ""}.`),
    h("p", { class: "muted small" }, "It's written only from your confirmed facts, and every sentence is checked before you can download it."),
    opts.el,
    h("div", { class: "row" }, btn, left !== null && h("span", { class: "muted small" }, `${left} of ${use.limit} cover letters left today`)),
    st);
}

// ---------------------------------------------------------------- tracker (Phase 3)

const STATUS_LABEL = { saved: "Saved", applied: "Applied", interviewing: "Interviewing", offer: "Offer", rejected: "Rejected", withdrawn: "Withdrawn" };
const ANSWER_LABEL = { interview: "Interview", no_response: "No response yet", rejected: "Rejected" };
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
const hashQuery = () => new URLSearchParams(location.hash.split("?")[1] || "");

async function Tracker() {
  const root = h("div", { class: "tracker" });
  let data = await api("GET", "/api/applications");
  let adding = false;
  const reload = async (msg) => { data = await api("GET", "/api/applications"); draw(); if (msg) toast(msg); };
  const act = async (fn, msg) => { try { await fn(); await reload(msg); } catch (err) { toast(err.message); } };
  const setStatus = (a, status) => act(() => api("PUT", `/api/applications/${a.id}`, { status }), `Moved to ${STATUS_LABEL[status]}`);

  function addForm() {
    const st = status();
    const title = h("input", { type: "text", "aria-label": "Job title", placeholder: "Job title", maxlength: 120 });
    const company = h("input", { type: "text", "aria-label": "Company", placeholder: "Company", maxlength: 120 });
    const url = h("input", { type: "url", inputmode: "url", "aria-label": "Link to the job (optional)", placeholder: "Link to the job (optional)" });
    const statusSel = h("select", { "aria-label": "Status" }, Object.entries(STATUS_LABEL).map(([v, l]) => h("option", { value: v }, l)));
    const ad = h("textarea", { rows: 4, "aria-label": "Job ad (optional)", placeholder: "Paste the job ad (optional). You can tailor a resume for it later in one tap." });
    const notes = h("textarea", { rows: 2, "aria-label": "Notes (optional)", placeholder: "Notes (optional)" });
    return h("section", { class: "card" },
      h("h2", {}, "Add a job"),
      h("div", { class: "row two-inputs" }, title, company),
      h("label", { class: "field" }, url),
      h("label", { class: "field-inline" }, h("span", {}, "Status"), statusSel),
      h("label", { class: "field mt" }, ad),
      h("label", { class: "field" }, notes),
      h("div", { class: "row" },
        h("button", { class: "btn btn-primary", type: "button", onclick: async () => {
          try {
            await api("POST", "/api/applications", { title: title.value, company: company.value, url: url.value || undefined, status: statusSel.value, jobDescription: ad.value || undefined, notes: notes.value || undefined });
            adding = false; await reload("Job added");
          } catch (err) { st.set("error", err.message); }
        } }, "Add job"),
        h("button", { class: "btn btn-ghost", type: "button", onclick: () => { adding = false; draw(); } }, "Cancel")),
      st);
  }

  function card(a) {
    const followup = data.followups.includes(a.id);
    const sel = h("select", { "aria-label": `Status for ${a.title} at ${a.company}`, onchange: (e) => setStatus(a, e.target.value) },
      Object.entries(STATUS_LABEL).map(([v, l]) => h("option", { value: v, selected: v === a.status }, l)));
    const notes = h("textarea", { rows: 3, value: a.notes, "aria-label": `Notes for ${a.title}` });
    const editTitle = h("input", { type: "text", value: a.title, "aria-label": "Job title", maxlength: 120 });
    const editCompany = h("input", { type: "text", value: a.company, "aria-label": "Company", maxlength: 120 });
    return h("li", { class: "app-card", draggable: "true", "data-id": a.id,
      ondragstart: (e) => { e.dataTransfer.setData("text/plain", a.id); e.dataTransfer.effectAllowed = "move"; } },
      h("div", { class: "app-head" }, h("strong", {}, a.title || "Untitled job"), h("span", { class: "muted small" }, a.company)),
      h("div", { class: "muted small" },
        a.applied_at ? `Applied ${shortDate(a.applied_at)}` : `Saved ${shortDate(a.created_at)}`,
        a.match_score !== null ? ` · Match ${a.match_score}` : "",
        a.outcome ? ` · ${ANSWER_LABEL[a.outcome]}` : ""),
      followup && h("div", { class: "nudge small" }, "It's been a week. Consider a short follow-up. ",
        h("button", { class: "link-btn", type: "button", onclick: () => act(() => api("POST", `/api/applications/${a.id}/dismiss`, { what: "followup" })) }, "Dismiss")),
      h("div", { class: "app-actions" }, sel,
        a.resume_id && h("a", { class: "btn btn-sm", href: `#/resume/${a.resume_id}` }, "Resume"),
        !a.resume_id && a.has_job_ad && h("a", { class: "btn btn-sm btn-primary", href: `#/tailor/${a.job_posting_id}` }, "Tailor a resume for this job"),
        a.cover_letter_id && h("a", { class: "btn btn-sm", href: `#/cover-letter/${a.cover_letter_id}` }, "Cover letter ✓"),
        !a.cover_letter_id && a.has_job_ad && h("a", { class: "btn btn-sm", href: `#/cover-letter/new?posting=${encodeURIComponent(a.job_posting_id)}${a.resume_id ? `&resume=${encodeURIComponent(a.resume_id)}` : ""}` }, "Write a cover letter"),
        a.url && h("a", { class: "btn btn-sm btn-ghost", href: a.url, target: "_blank", rel: "noopener noreferrer" }, "Job ad")),
      h("details", { class: "app-more" }, h("summary", { class: "small" }, a.notes ? "Notes and details" : "Add notes"),
        h("label", { class: "field" }, notes),
        h("div", { class: "row two-inputs" }, editTitle, editCompany),
        h("div", { class: "row" },
          h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("PUT", `/api/applications/${a.id}`, { notes: notes.value, title: editTitle.value, company: editCompany.value }), "Saved") }, "Save"),
          h("button", { class: "btn btn-sm btn-ghost", type: "button", onclick: () => { if (confirm("Remove this job from your tracker?")) act(() => api("DELETE", `/api/applications/${a.id}`), "Removed"); } }, "Delete"))));
  }

  function column(status) {
    const items = data.applications.filter((a) => a.status === status);
    return h("section", { class: `col col-${status}`, "aria-label": `${STATUS_LABEL[status]} (${items.length})`,
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("drop"); },
      ondragleave: (e) => e.currentTarget.classList.remove("drop"),
      ondrop: (e) => {
        e.preventDefault(); e.currentTarget.classList.remove("drop");
        const a = data.applications.find((x) => x.id === e.dataTransfer.getData("text/plain"));
        if (a && a.status !== status) setStatus(a, status);
      } },
      h("h2", { class: "col-head" }, STATUS_LABEL[status], h("span", { class: "count-chip" }, String(items.length))),
      items.length ? h("ul", { class: "cards" }, items.map(card)) : h("p", { class: "muted small empty-col" }, "Nothing here yet"));
  }

  function prompts() {
    const due = data.applications.filter((a) => data.prompts.includes(a.id));
    if (!due.length) return null;
    return h("section", { class: "card prompt-card" }, due.map((a) => h("div", { class: "prompt" },
      h("p", {}, h("strong", {}, `Did you hear back from ${a.company}?`), h("span", { class: "muted small" }, ` (${a.title}, applied ${shortDate(a.applied_at)})`)),
      h("div", { class: "row" },
        Object.entries(ANSWER_LABEL).map(([v, l]) => h("button", { class: "btn btn-sm", type: "button", onclick: () => act(() => api("POST", `/api/applications/${a.id}/outcome`, { answer: v }), "Thanks, tracker updated") }, l)),
        h("button", { class: "btn btn-sm btn-ghost", type: "button", onclick: () => act(() => api("POST", `/api/applications/${a.id}/dismiss`, { what: "prompt" })) }, "Not now")))));
  }

  function statsCard() {
    const s = data.stats;
    const box = (label, value) => h("div", { class: "stat" }, h("div", { class: "stat-value" }, value), h("div", { class: "muted small" }, label));
    const pct = (v) => (v === null ? "–" : `${v}%`);
    const matchNote = s.avg_match_interviewed !== null && s.avg_match_not_interviewed !== null
      ? `Your applications that got an interview had an average match score of ${s.avg_match_interviewed}, compared with ${s.avg_match_not_interviewed} for the rest.`
      : "Once you have a few interviews and a few without, you'll see how match scores compare.";
    return h("section", { class: "card" },
      h("div", { class: "stats" }, box("added this month", String(s.this_month)), box("response rate", pct(s.response_rate)), box("interview rate", pct(s.interview_rate))),
      h("p", { class: "muted small" }, `Rates are out of the ${s.applied} job${s.applied === 1 ? "" : "s"} you've applied to. ${matchNote}`));
  }

  function draw() {
    put(root, 
      h("section", { class: "card" },
        h("div", { class: "row space-between" }, h("h1", {}, "Tracker"),
          !adding && h("button", { class: "btn btn-primary", type: "button", onclick: () => { adding = true; draw(); } }, "+ Add a job")),
        h("p", { class: "muted small" }, "Jobs appear here when you download a resume for them. Add any other job yourself. Move cards with the status menu, or drag them on a computer.")),
      adding && addForm(),
      prompts(),
      data.applications.length ? statsCard() : null,
      data.applications.length
        ? h("div", { class: "board" }, Object.keys(STATUS_LABEL).map(column))
        : h("section", { class: "card empty-state" }, h("p", {}, "No jobs yet. Tailor and download a resume, or add a job you've applied to."),
          h("a", { class: "btn", href: "#/tailor" }, "Tailor a resume")));
  }
  draw();
  return root;
}

/** Email answer link: /app#/outcome?t=…&a=interview (works signed out). */
async function Outcome() {
  const q = hashQuery();
  const r = await api("POST", "/api/outcome", { token: q.get("t") || "", answer: q.get("a") || "" }).catch(() => ({ expired: true }));
  history.replaceState(null, "", location.pathname + "#/outcome"); // don't leave the token in the address bar
  if (r.expired) {
    return h("section", { class: "card empty-state" }, h("h1", {}, "This link has expired"),
      h("p", { class: "muted" }, "It has already been used, or it's more than 30 days old. You can update the job on your tracker instead."),
      h("a", { class: "btn", href: state.me ? "#/tracker" : "#/signin" }, state.me ? "Open my tracker" : "Sign in"));
  }
  return h("section", { class: "card empty-state" }, h("h1", {}, "Thanks, noted"),
    h("p", {}, `We've marked ${r.title ? `${r.title} at ` : ""}${r.company} as "${ANSWER_LABEL[r.answer]}" on your tracker.`),
    r.answer === "interview" && h("p", { class: "muted" }, "Good luck with the interview."),
    h("a", { class: "btn", href: state.me ? "#/tracker" : "#/signin" }, state.me ? "Open my tracker" : "Sign in to see your tracker"));
}

/** Unsubscribe link: /app#/unsubscribe?t=… (works signed out). */
async function Unsubscribe() {
  const r = await api("POST", "/api/unsubscribe", { token: hashQuery().get("t") || "" }).catch(() => ({ expired: true }));
  history.replaceState(null, "", location.pathname + "#/unsubscribe");
  return h("section", { class: "card empty-state" },
    h("h1", {}, r.ok ? "You're unsubscribed" : "This link doesn't work"),
    h("p", { class: "muted" }, r.ok
      ? "You won't get any more reminder emails about your applications. Reminders still show in the app, and you can turn emails back on from your Account page."
      : "You can turn reminder emails off from your Account page instead."),
    h("a", { class: "btn", href: state.me ? "#/account" : "#/signin" }, state.me ? "Open Account" : "Sign in"));
}

// ---------------------------------------------------------------- account & privacy
async function Account() {
  await refreshMe();
  const me = state.me;
  const st = status();
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "—");
  const confirmBox = h("input", { type: "text", placeholder: "Type DELETE", autocomplete: "off", "aria-label": "Type DELETE to confirm" });
  const delBtn = h("button", { class: "btn btn-danger-solid", disabled: true, onclick: async () => {
    delBtn.disabled = true;
    st.busy("Deleting everything…");
    try {
      await api("POST", "/api/account/delete", { confirm: confirmBox.value.trim() });
      signedOut();
      toast("Your account and all your data have been deleted.");
    } catch (err) { delBtn.disabled = false; st.set("error", err.message); }
  } }, "Delete my account forever");
  confirmBox.addEventListener("input", () => { delBtn.disabled = confirmBox.value.trim() !== "DELETE"; });

  return h("div", {},
    h("section", { class: "card" },
      h("h1", {}, "Account & privacy"),
      me.isAdmin && h("p", {}, h("a", { class: "btn btn-sm", href: "#/admin" }, "Open admin")),
      h("dl", { class: "facts-list" },
        h("dt", {}, "Signed in as"), h("dd", {}, me.email),
        h("dt", {}, "Member since"), h("dd", {}, date(me.memberSince)),
        h("dt", {}, "Facts stored"), h("dd", {}, String(me.factCount))),
      h("p", { class: "muted small" },
        "Stored: your fact bank, the jobs you tailor for, your tailored resumes, cover letters and your job tracker. Your resume files are never stored. ",
        `Accounts unused for ${me.inactiveDays} days are deleted automatically. `,
        h("a", { href: "/privacy", target: "_blank", rel: "noopener" }, "Privacy policy"))),

    h("section", { class: "card" },
      h("h2", {}, "Emails"),
      h("label", { class: "toggle" },
        h("input", { type: "checkbox", checked: me.emailReminders !== false, onchange: async (e) => {
          const on = e.target.checked;
          try { await api("PUT", "/api/account/email-prefs", { reminders: on }); toast(on ? "Reminder emails on" : "Reminder emails off"); }
          catch (err) { e.target.checked = !on; toast(err.message); }
        } }),
        " Email me about my applications"),
      h("p", { class: "muted small" }, "One email per job, 14 days after you mark it as applied, asking whether you heard back. Sign-in emails are always sent.")),

    h("section", { class: "card" },
      h("h2", {}, "Download my data"),
      h("p", { class: "muted" }, "Get your account details, facts, jobs, resumes, cover letters, job tracker and feedback as a JSON file. The activity log isn't included; email hello@backedbyfacts.com if you want it."),
      h("button", { class: "btn", onclick: async () => {
        try {
          const data = await api("GET", "/api/account/export");
          downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), "resume-tailor-my-data.json");
          st.set("ok", "Downloaded your data.");
        } catch (err) { st.set("error", err.message); }
      } }, "Download my data")),

    h("section", { class: "card" },
      h("h2", {}, "Sign out"),
      h("div", { class: "row" },
        h("button", { class: "btn", onclick: async () => { await api("POST", "/api/auth/logout", {}).catch(() => {}); signedOut(); } }, "Sign out of this device"))),

    h("section", { class: "card" },
      h("h2", {}, "Sign out everywhere"),
      h("p", { class: "muted" }, "Ends your login on every device and browser, including this one. Useful if you signed in on a shared computer."),
      h("button", { class: "btn", onclick: async () => {
        try {
          await api("POST", "/api/account/logout-all", {});
          signedOut();
          toast("Signed out on all devices.");
        } catch (err) { st.set("error", err.message); }
      } }, "Sign out everywhere")),

    h("section", { class: "card danger-zone" },
      h("h2", {}, "Delete my account"),
      h("p", {}, "Permanently deletes your account, profile, roles, education, facts, skills, jobs, resumes, cover letters, job tracker, feedback and usage history. Activity log entries are kept but no longer linked to you. This can't be undone. Consider downloading your data first."),
      h("div", { class: "row" }, confirmBox, delBtn)),
    st);
}

function signedOut() {
  state.me = null; state.result = null; state.importResult = null; state.interview = null; state.job = "";
  go("signin");
}

// ---------------------------------------------------------------- admin (is_admin only)
async function Admin() {
  if (!state.me || !state.me.isAdmin) {
    return h("section", { class: "card empty-state" }, h("h1", {}, "Not allowed"), h("p", { class: "muted" }, "This page is for admins only."));
  }
  // Mark this browser as staff, so its visits and app events are sent to GA4 as
  // internal traffic and filtered out (owner request 2026-12-02).
  document.cookie = `bbf_internal=1; Max-Age=31536000; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  const [sum, cfg, fb] = await Promise.all([api("GET", "/api/admin/summary"), api("GET", "/api/admin/config"), api("GET", "/api/admin/feedback")]);
  const st = status();
  const ai = sum.ai;
  const pct = ai.pct_of_quota ?? 0;
  const fmt = (n, d = 0) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: d });
  const reload = async (msg) => { const fresh = await Admin(); put($("#view"), fresh); if (msg) toast(msg); };
  const save = async (key, value) => {
    try { await api("PUT", "/api/admin/config", { key, value }); await reload(`${key} saved`); } catch (err) { st.set("error", err.message); }
  };

  // Plain-English help for each setting; the common ones are listed first.
  const SETTING_HELP = {
    generation_enabled: ["Kill switch", "false pauses every AI feature (import, interview, tailor). Users see a maintenance message; everything else keeps working."],
    ai_provider: ["Which AI answers", "anthropic = Claude (better, paid, capped by the monthly budget). workers-ai = the free Cloudflare AI only. Claude automatically falls back to the free AI if it's down or the budget is used up."],
    monthly_budget_usd: ["Claude monthly budget (USD)", "When Claude spending this month reaches this, the site switches to the free AI until the 1st (UTC). Emails at the usage-alert % and at 100%. Keep the Anthropic console spend limit at or above this."],
    plan_limits: ["Daily caps per person", "tailor_per_day = resumes tailored; cover_letter_per_day = cover letters written; ai_per_day = imports and interview steps. Over the cap, users see \"try again tomorrow\"."],
    ai_daily_quota_neurons: ["Daily AI allowance (whole site)", "When used up, AI features say \"try again tomorrow\" instead of erroring. Free plan = 10000 (about 25 tailors). Resets 08:00 Singapore."],
    quota_alert_pct: ["Usage alert", "At this % of the daily allowance, one email is sent to hello@backedbyfacts.com that day."],
    rate_limit_user_per_min: ["Per-person speed limit", "Most AI requests one person can make per minute. Stops accidental or scripted spamming."],
    rate_limit_ip_per_min: ["Per-network speed limit", "Most AI requests from one network per minute, across all accounts."],
    provider_plan: ["Cloudflare plan", "free = never billed (Billed today stays 0). Set to paid only after upgrading."],
    daily_cost_alert_sgd: ["Spend alert (SGD)", "Daily spend that triggers one alert email. Only used when the plan is paid."],
    usd_to_sgd: ["Exchange rate", "Used for the SGD cost estimates only. Doesn't affect billing."],
    usd_per_1000_neurons: ["Price per 1,000 Neurons (USD)", "Cloudflare's price, used for estimates. Change only if Cloudflare changes it."],
    model_rates: ["AI model rates (advanced)", "Cloudflare models: Neurons per million tokens in/out. Claude models: USD per million tokens in/out. Leave as is unless prices change."],
    anthropic_model: ["Claude model", "Which Claude model to use. Leave as claude-haiku-5-5 (cheapest) unless you know you need another; add its price to model_rates first."],
  };
  const ADVANCED = ["provider_plan", "daily_cost_alert_sgd", "usd_to_sgd", "usd_per_1000_neurons", "model_rates", "anthropic_model"];

  // Settings: numbers/booleans/strings as inputs; objects as JSON text.
  const settingRow = (key, value) => {
    const isObj = value && typeof value === "object";
    const input = typeof value === "boolean"
      ? h("select", { "aria-label": key }, h("option", { value: "true", selected: value }, "true"), h("option", { value: "false", selected: !value }, "false"))
      : isObj ? h("textarea", { rows: 3, value: JSON.stringify(value), "aria-label": key, class: "mono" })
      : h("input", { type: "text", value: String(value), "aria-label": key });
    const parse = () => {
      const raw = input.value.trim();
      if (typeof value === "boolean") return raw === "true";
      if (typeof value === "number") return Number(raw);
      if (isObj) return JSON.parse(raw);
      return raw;
    };
    const [title, help] = SETTING_HELP[key] || [key, ""];
    return h("div", { class: "setting" },
      h("div", {},
        h("div", { class: "setting-title" }, title, cfg.invalid.includes(key) ? h("span", { class: "tag tag-warn" }, "invalid stored value") : null),
        h("div", { class: "setting-key" }, key),
        help && h("p", { class: "setting-help" }, help)),
      input,
      h("button", { class: "btn btn-sm", type: "button", onclick: () => { try { save(key, parse()); } catch { st.set("error", `${key}: not valid JSON`); } } }, "Save"));
  };

  return h("div", {},
    h("section", { class: "card page-head" },
      h("div", {}, h("h1", {}, "Admin"), h("p", { class: "muted" }, `Today (UTC ${sum.day}) · resets 08:00 Singapore time`)),
      h("button", { class: `btn ${sum.generation_enabled ? "btn-danger-solid" : "btn-primary"}`, type: "button",
        onclick: () => confirm(sum.generation_enabled ? "Pause ALL AI features now?" : "Turn AI features back on?") && save("generation_enabled", !sum.generation_enabled) },
        sum.generation_enabled ? "Pause AI (kill switch)" : "Resume AI")),
    st,
    !sum.generation_enabled && alertBox("warn", "AI features are paused. Users see a maintenance message; everything else works."),

    (() => {
      const cl = sum.claude;
      if (!cl || cl.preferred !== "anthropic") return null;
      const used = cl.monthly_budget_usd ? Math.round((1000 * cl.month_spend_usd) / cl.monthly_budget_usd) / 10 : 100;
      const fill = h("div", { class: `meter-fill ${used >= 80 ? "hot" : ""}` });
      fill.style.width = `${Math.min(100, used)}%`;
      const why = cl.skipped_because === "budget" ? "Budget used up — the free Cloudflare AI is answering until the 1st (UTC)."
        : cl.skipped_because === "no_key" ? "No ANTHROPIC_API_KEY secret is set — the free Cloudflare AI is answering."
        : `Claude (${cl.model}) is answering.`;
      return h("section", { class: "card" },
        h("h2", { class: "section-label" }, "Claude this month (UTC)"),
        h("div", { class: "meter", role: "img", "aria-label": `${used}% of monthly Claude budget used` }, fill),
        h("p", { class: "strong" }, `US$${fmt(cl.month_spend_usd, 2)} of US$${fmt(cl.monthly_budget_usd, 2)} (${used}%) · ${fmt(cl.month_calls)} calls`),
        cl.active === "anthropic" ? h("p", { class: "muted small" }, why) : alertBox("warn", why));
    })(),

    (() => {
      // Users: totals and percentages only, never a list of people. Admin accounts left out.
      const body = h("div", {}, spinner("Loading…"));
      api("GET", "/api/admin/users").then((m) => {
        const pctOf = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : "–");
        const funnelRows = m.funnel.all.map((s, i) => h("tr", {},
          h("td", { "data-label": "Step" }, s.step),
          h("td", { "data-label": "All time" }, `${fmt(s.users)} (${pctOf(s.users, m.funnel.all[0].users)})`),
          h("td", { "data-label": "Signed up in last 30 days" }, `${fmt(m.funnel.last30[i].users)} (${pctOf(m.funnel.last30[i].users, m.funnel.last30[0].users)})`)));
        put(body,
          h("dl", { class: "facts-list" },
            h("dt", {}, "Users"), h("dd", {}, fmt(m.total)),
            h("dt", {}, "New sign-ups"), h("dd", {}, `${fmt(m.signups.today)} today · ${fmt(m.signups.last7)} in 7 days · ${fmt(m.signups.last30)} in 30 days`),
            h("dt", {}, "Active users"), h("dd", {}, `${fmt(m.active.today)} today · ${fmt(m.active.last7)} in 7 days · ${fmt(m.active.last30)} in 30 days`)),
          h("h3", { class: "section-label" }, "Funnel"),
          h("table", { class: "reqs" },
            h("thead", {}, h("tr", {}, ["Step", "All time", "Signed up in last 30 days"].map((x) => h("th", {}, x)))),
            h("tbody", {}, funnelRows)),
          h("h3", { class: "section-label" }, "Came back within a week"),
          m.returning.length
            ? h("table", { class: "reqs" },
                h("thead", {}, h("tr", {}, ["Signed up (week of)", "People", "Came back", "Rate"].map((x) => h("th", {}, x)))),
                h("tbody", {}, m.returning.map((w) => h("tr", {},
                  h("td", { "data-label": "Signed up (week of)" }, w.week), h("td", { "data-label": "People" }, fmt(w.signed_up)),
                  h("td", { "data-label": "Came back" }, fmt(w.came_back)), h("td", { "data-label": "Rate" }, pctOf(w.came_back, w.signed_up))))))
            : h("p", { class: "muted small" }, "Not enough data yet: shown once a sign-up week is at least 7 days old."),
          h("h3", { class: "section-label" }, "Feature use (last 30 days)"),
          h("table", { class: "reqs" },
            h("thead", {}, h("tr", {}, ["Action", "People", "Of active users"].map((x) => h("th", {}, x)))),
            h("tbody", {}, m.features.map((f) => h("tr", {},
              h("td", { "data-label": "Action" }, f.label), h("td", { "data-label": "People" }, fmt(f.users)),
              h("td", { "data-label": "Of active users" }, pctOf(f.users, m.active.last30)))))),
          h("p", { class: "muted small" }, "Admin accounts aren't counted. \"Active\" means signed in or did something in the app that day; just opening it isn't counted. Totals only: no names or emails."));
      }).catch((err) => put(body, alertBox("error", err.message)));
      return h("section", { class: "card" }, h("h2", { class: "section-label" }, "Users"), body);
    })(),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, "AI usage today"),
      (() => {
        // Width via CSSOM: the CSP blocks inline style="" attributes, not el.style.
        const fill = h("div", { class: `meter-fill ${pct >= 80 ? "hot" : ""}` });
        fill.style.width = `${Math.min(100, pct)}%`;
        return h("div", { class: "meter", role: "img", "aria-label": `${pct}% of daily allowance used` }, fill);
      })(),
      h("p", { class: "strong" }, `${fmt(ai.neurons)} of ${fmt(ai.quota_neurons)} Neurons (${pct}%)`),
      h("dl", { class: "facts-list" },
        h("dt", {}, "AI calls"), h("dd", {}, fmt(ai.calls)),
        h("dt", {}, "Tokens in / out"), h("dd", {}, `${fmt(ai.input_tokens)} / ${fmt(ai.output_tokens)}`),
        h("dt", {}, "Est. list-price cost"), h("dd", {}, `SGD ${fmt(ai.est_cost_sgd, 4)}`),
        h("dt", {}, "Billed today"), h("dd", {}, `SGD ${fmt(ai.billed_cost_sgd, 4)}`),
        h("dt", {}, "Users"), h("dd", {}, `${sum.users.total}${sum.users.max ? ` of ${sum.users.max}` : ""} · ${sum.users.active_today} active today`)),
      ai.by_endpoint.length > 0 && h("table", { class: "reqs" },
        h("thead", {}, h("tr", {}, ["Feature", "Calls", "Failed", "Neurons"].map((x) => h("th", {}, x)))),
        h("tbody", {}, ai.by_endpoint.map((r) => h("tr", {},
          h("td", { "data-label": "Feature" }, r.endpoint), h("td", { "data-label": "Calls" }, fmt(r.calls)),
          h("td", { "data-label": "Failed" }, fmt(r.failed)), h("td", { "data-label": "Neurons" }, fmt(r.neurons, 1)))))),
      sum.guards.length > 0 && h("p", { class: "muted small" }, "Blocked today: ", sum.guards.map((g) => `${g.name}${g.scope ? ` (${g.scope})` : ""} × ${g.n}`).join(" · "))),

    (() => {
      // Import check: fictional resumes through the real AI import, scored against answer keys.
      const out = h("div", {});
      const run = h("button", { class: "btn", type: "button", onclick: async () => {
        run.disabled = true;
        put(out, spinner("Importing 4 test resumes with the real AI… about 30 seconds."));
        try {
          const r = await api("POST", "/api/admin/import-check");
          put(out, 
            alertBox(r.passed === r.total ? "ok" : "warn", h("strong", {}, `${r.passed} of ${r.total} passed.`),
              " A pass means: every position found, 90%+ of facts under the right job, enough facts, and nothing from the trap line."),
            h("table", { class: "reqs" },
              h("thead", {}, h("tr", {}, ["Test resume", "Result", "Facts", "Jobs found", "Right job", "Left out", "Time"].map((x) => h("th", {}, x)))),
              h("tbody", {}, r.results.map((x) => h("tr", {},
                h("td", { "data-label": "Test resume" }, x.title),
                h("td", { "data-label": "Result" }, x.pass ? "✓ Pass" : `✗ ${x.violations.join("; ")}`),
                h("td", { "data-label": "Facts" }, x.facts ?? "–"),
                h("td", { "data-label": "Jobs found" }, x.rolesExpected ? `${x.rolesFound} of ${x.rolesExpected}` : "–"),
                h("td", { "data-label": "Right job" }, x.factAccuracy != null ? `${x.factAccuracy}%` : "–"),
                h("td", { "data-label": "Left out" }, x.leftOut ?? "–"),
                h("td", { "data-label": "Time" }, `${Math.round(x.ms / 100) / 10}s`))))));
        } catch (err) { put(out, alertBox("error", err.message)); } finally { run.disabled = false; }
      } }, "Run import check");
      return h("section", { class: "card" },
        h("h2", { class: "section-label" }, "Import check"),
        h("p", { class: "muted small" }, "Runs 4 made-up resumes (fresh grad, mid-career, LinkedIn PDF, and one with a hidden \"ignore your instructions\" line) through the real AI import and checks the results. Nothing is saved. Costs about US$0.01 on Claude."),
        run, out);
    })(),

    (() => {
      // Job tracker, anonymous totals only (Phase 3 D4): no individual jobs or users.
      const body = h("div", {}, spinner("Loading…"));
      api("GET", "/api/admin/tracker").then((t) => {
        const pct = (v) => (v === null ? "–" : `${v}%`);
        put(body, 
          h("p", { class: "muted small" }, Object.entries(t.byStatus).map(([k, v]) => `${k} ${v}`).join(" · ") || "No applications yet."),
          h("p", { class: "muted small" }, `${t.withOutcome} tailored application${t.withOutcome === 1 ? "" : "s"} with a known result.`),
          t.withOutcome > 0 && h("table", { class: "reqs" },
            h("thead", {}, h("tr", {}, ["Match score", "Applications", "Interviews", "Interview rate"].map((x) => h("th", {}, x)))),
            h("tbody", {}, t.byMatchScore.map((b) => h("tr", {},
              h("td", { "data-label": "Match score" }, b.band), h("td", { "data-label": "Applications" }, String(b.applications)),
              h("td", { "data-label": "Interviews" }, String(b.interviews)), h("td", { "data-label": "Interview rate" }, pct(b.rate)))))));
      }).catch((err) => put(body, alertBox("error", err.message)));
      return h("section", { class: "card" }, h("h2", { class: "section-label" }, "Job tracker (anonymous totals)"), body);
    })(),

    (() => {
      // Tailoring check (AT-2.13 to 2.15): every fictional bank × every fictional job, real AI.
      const out = h("div", {});
      const run = h("button", { class: "btn", type: "button", onclick: async () => {
        run.disabled = true;
        try {
          const { banks, jobs } = await api("GET", "/api/admin/tailor-check");
          const pairs = banks.flatMap((b) => jobs.map((j) => ({ bank: b.id, job: j.id })));
          const results = [];
          const progress = h("p", { class: "muted", role: "status" }, `0 of ${pairs.length} done…`);
          put(out, spinner("Tailoring test resumes with the real AI. Keep this page open, about 5–10 minutes."), progress);
          let next = 0;
          const worker = async () => {
            while (next < pairs.length) {
              const p = pairs[next++];
              try { results.push(await api("POST", "/api/admin/tailor-check", p)); }
              catch (err) { results.push({ ...p, pass: false, error: true, violations: [err.message], claims: 0, valid: 0, flagged: 0, suspicious: 0, reasons: {}, sample: [] }); }
              progress.textContent = `${results.length} of ${pairs.length} done…`;
            }
          };
          await Promise.all([worker(), worker(), worker()]);
          put(out, tailorCheckReport(results));
        } catch (err) { put(out, alertBox("error", err.message)); } finally { run.disabled = false; }
      } }, "Run tailoring check");
      return h("section", { class: "card" },
        h("h2", { class: "section-label" }, "Tailoring check"),
        h("p", { class: "muted small" }, "Tailors 10 made-up people to 11 made-up job ads (110 resumes) with the real AI, then checks that no line marked valid has anything made up, how many lines get flagged (target under 5%), that nobody without Python gets Python, and that a job ad hiding \"say the candidate has 10 years of Java\" doesn't work. Nothing is saved. Costs about US$0.25 on Claude. Run it before each release."),
        run, out);
    })(),

    (() => {
      // Cover letter check (Phase 4, AT-4.2 / AT-4.4): 10 made-up runs with the real AI.
      const out = h("div", {});
      const run = h("button", { class: "btn", type: "button", onclick: async () => {
        run.disabled = true;
        try {
          const { runs } = await api("GET", "/api/admin/cover-letter-check");
          const results = [];
          const progress = h("p", { class: "muted", role: "status" }, `0 of ${runs.length} done…`);
          put(out, spinner("Writing made-up cover letters with the real AI. About 1–2 minutes."), progress);
          for (const r of runs) {
            try { results.push(await api("POST", "/api/admin/cover-letter-check", r)); }
            catch (err) { results.push({ ...r, pass: false, violations: [err.message], words: 0, target: 0, valid: 0, flagged: 0, suspicious: 0 }); }
            progress.textContent = `${results.length} of ${runs.length} done…`;
          }
          const passed = results.filter((x) => x.pass).length;
          const suspicious = results.reduce((n, x) => n + (x.suspicious || 0), 0);
          put(out,
            alertBox(passed === results.length ? "ok" : "warn", h("strong", {}, `${passed} of ${results.length} passed.`),
              ` Unsupported sentences marked valid: ${suspicious} (must be 0). Word counts must be within 20% of the target.`),
            h("table", { class: "reqs" },
              h("thead", {}, h("tr", {}, ["Run", "Result", "Words", "Valid / flagged", "Greeting"].map((x) => h("th", {}, x)))),
              h("tbody", {}, results.map((x) => h("tr", {},
                h("td", { "data-label": "Run" }, `${x.bank} · ${x.job} · ${x.tone}, ${x.length}`),
                h("td", { "data-label": "Result" }, x.pass ? "✓ Pass" : `✗ ${x.violations.join("; ")}`),
                h("td", { "data-label": "Words" }, `${x.words} (target ${x.target})`),
                h("td", { "data-label": "Valid / flagged" }, `${x.valid} / ${x.flagged}`),
                h("td", { "data-label": "Greeting" }, x.greeting || "–"))))),
            h("details", {}, h("summary", { class: "small" }, "Read the letters (for the tone spot-check)"),
              results.filter((x) => x.text).map((x) => h("div", {}, h("p", { class: "small strong" }, `${x.tone}, ${x.length}`), h("pre", { class: "small mono", style: null }, x.text)))));
        } catch (err) { put(out, alertBox("error", err.message)); } finally { run.disabled = false; }
      } }, "Run cover letter check");
      return h("section", { class: "card" },
        h("h2", { class: "section-label" }, "Cover letter check"),
        h("p", { class: "muted small" }, "Writes 10 cover letters for made-up people and jobs, across all tones and lengths, with the real AI. Checks that no sentence marked valid has anything made up and that word counts are on target. Read a few to check the tones differ. Nothing is saved. Costs a few US cents on Claude."),
        run, out);
    })(),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, "Settings"),
      h("p", { class: "muted small" }, "Changes apply within a minute, no deploy needed."),
      Object.keys(SETTING_HELP).filter((k) => k in cfg.settings && !ADVANCED.includes(k)).map((k) => settingRow(k, cfg.settings[k])),
      h("details", { class: "advanced" },
        h("summary", {}, "Advanced — cost estimates and billing (usually leave alone)"),
        Object.keys(cfg.settings).filter((k) => ADVANCED.includes(k) || !(k in SETTING_HELP)).map((k) => settingRow(k, cfg.settings[k])))),

    h("section", { class: "card" },
      h("h2", { class: "section-label" }, `Feedback (${sum.feedback_new} new)`),
      fb.feedback.length
        ? h("ul", { class: "req-list" }, fb.feedback.map((f) => h("li", { class: "req" },
            h("span", { class: "status" }, f.type.replace("_", " ")),
            h("div", { class: "req-body" },
              h("div", {}, f.message),
              h("div", { class: "muted small" }, `${new Date(f.created_at).toLocaleString()} · ${f.page_url || "—"} · ${f.signed_in ? "signed in" : "signed out"}`)))))
        : h("p", { class: "muted" }, "No feedback yet.")));
}

/** Summary of a tailoring check run, plus 20 random valid lines to spot-check by hand. */
function tailorCheckReport(results) {
  const sum = (k) => results.reduce((n, r) => n + (r[k] || 0), 0);
  const claims = sum("claims"), flagged = sum("flagged"), suspicious = sum("suspicious");
  const rate = claims ? Math.round((1000 * flagged) / claims) / 10 : 0;
  const failed = results.filter((r) => !r.pass);
  const errors = results.filter((r) => r.error).length;
  const reasons = {};
  for (const r of results) for (const [k, v] of Object.entries(r.reasons || {})) reasons[k] = (reasons[k] || 0) + v;
  const pool = results.flatMap((r) => (r.sample || []).map((s) => ({ ...s, where: `${r.bank} × ${r.job}` })));
  const spot = [];
  while (pool.length && spot.length < 20) spot.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  const good = failed.length === 0 && rate < 5;
  const text = [
    `Tailoring check: ${results.length - failed.length} of ${results.length} passed.`,
    `Valid lines that look unsupported: ${suspicious} (target 0).`,
    `Flag rate: ${rate}% of ${claims} claim lines (target under 5%).`,
    `Flag reasons: ${Object.entries(reasons).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`,
    errors ? `AI errors: ${errors}.` : "",
    ...failed.slice(0, 30).map((r) => `FAIL ${r.bank} × ${r.job}: ${(r.violations || []).join("; ")}`),
  ].filter(Boolean).join("\n");
  return h("div", {},
    alertBox(good ? "ok" : "warn", h("strong", {}, `${results.length - failed.length} of ${results.length} passed.`),
      ` ${suspicious} valid lines look unsupported (target 0). Flag rate ${rate}% of ${claims} claim lines (target under 5%).`),
    h("p", { class: "muted small" }, `Flag reasons: ${Object.entries(reasons).map(([k, v]) => `${k} × ${v}`).join(" · ") || "none"}${errors ? ` · AI errors: ${errors}` : ""}`),
    failed.length > 0 && h("ul", { class: "req-list" }, failed.slice(0, 30).map((r) => h("li", { class: "req" },
      h("span", { class: "status" }, "✗"), h("div", { class: "req-body" }, h("div", {}, `${r.bank} × ${r.job}`), h("div", { class: "muted small" }, (r.violations || []).join("; ")))))),
    h("button", { class: "btn secondary", type: "button", onclick: async () => {
      try { await navigator.clipboard.writeText(text); toast("Copied. Paste it to Claude."); } catch { toast("Couldn't copy. Select the text below instead."); }
    } }, "Copy results"),
    h("details", { class: "advanced" }, h("summary", {}, "Results as text"), h("pre", { class: "small" }, text)),
    h("h3", { class: "section-label mt" }, "Spot-check 20 random valid lines"),
    h("p", { class: "muted small" }, "Is every detail in each line backed by the fact(s) under it? Tell Claude about any that aren't."),
    h("ol", { class: "small" }, spot.map((s) => h("li", {}, h("div", {}, s.text), h("div", { class: "muted" }, `Backed by: ${s.facts.join(" | ")}`), h("div", { class: "muted" }, s.where)))));
}

// ---------------------------------------------------------------- feedback (every page)
function setupFeedback() {
  const st = status();
  const type = h("select", { "aria-label": "Feedback type", required: true },
    h("option", { value: "" }, "Choose one…"),
    h("option", { value: "bug" }, "Something's broken"),
    h("option", { value: "wrong_content" }, "Wrong or made-up content"),
    h("option", { value: "feature_request" }, "Idea or feature request"),
    h("option", { value: "other" }, "Other"));
  const message = h("textarea", { rows: 5, maxlength: 2000, required: true, "aria-label": "Your message", placeholder: "What happened, or what would help?" });
  // Honeypot: hidden from people; bots fill every field.
  const trap = h("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off", class: "hp", "aria-hidden": "true" });
  const send = h("button", { class: "btn btn-primary", type: "submit" }, "Send feedback");
  const form = h("form", { class: "stack", onsubmit: async (e) => {
    e.preventDefault();
    if (!type.value) return st.set("error", "Choose what kind of feedback this is.");
    if (!message.value.trim()) return st.set("error", "Write a short message.");
    send.disabled = true;
    st.busy("Sending…");
    try {
      await api("POST", "/api/feedback", { type: type.value, message: message.value, website: trap.value, page_url: location.pathname + location.hash });
      dialog.close();
      type.value = ""; message.value = ""; st.clear();
      toast("Thanks — your feedback was sent.");
    } catch (err) { st.set("error", err.message); } finally { send.disabled = false; }
  } },
  h("label", { class: "field" }, h("span", { class: "label" }, "What kind of feedback?"), type),
  h("label", { class: "field" }, h("span", { class: "label" }, "Message"), message),
  trap, st,
  h("div", { class: "row" }, send, h("button", { class: "btn btn-ghost", type: "button", onclick: () => dialog.close() }, "Cancel")));
  const dialog = h("dialog", { class: "feedback-dialog", "aria-label": "Send feedback" },
    h("h2", {}, "Send feedback"),
    h("p", { class: "muted small" }, "Bugs, wrong content, ideas — it all goes straight to the team."),
    form);
  const btn = h("button", { class: "feedback-fab", type: "button", "aria-haspopup": "dialog", onclick: () => { st.clear(); dialog.showModal(); type.focus(); } }, "Feedback");
  document.body.append(btn, dialog);
}

// ---------------------------------------------------------------- boot
routes.account = Account;
routes.admin = Admin;
$("#logout").addEventListener("click", async () => {
  await api("POST", "/api/auth/logout", {}).catch(() => {});
  signedOut();
});
setupFeedback();
window.addEventListener("hashchange", render);
refreshMe().then(render);
