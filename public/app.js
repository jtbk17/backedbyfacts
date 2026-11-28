// Resume Tailor — frontend. Vanilla JS, hash routes, no framework.
//
// SAFETY: every piece of text (especially AI output) is rendered with
// textContent via h(). This file never assigns innerHTML.

import { numberSpans, unsourcedNumbers } from "./shared/numbers.js";
import { readResumeFile, readTextUpload, fileKind, FileReadError, tidyResumeText } from "./files.js";
import {
  integrityLine, formatScore, createNudge, parseSkills, resumeToText,
  parseCsv, isTemplateCsv, templateCsvToReview, csvToText,
} from "./lib.js";

const MAX_RESUME = 30000;
const MAX_JOB = 15000;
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
  el.set = (kind, ...msg) => el.replaceChildren(kind ? alertBox(kind, ...msg) : "");
  el.busy = (msg) => el.replaceChildren(spinner(msg));
  el.clear = () => el.replaceChildren();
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

async function api(method, path, body) {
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
    if (res.status === 401 && !path.startsWith("/api/auth/")) { state.me = null; go("signin"); }
    throw new ApiError(res.status, data.error || {});
  }
  return data;
}

// ---------------------------------------------------------------- state + router

const state = { me: null, result: null, job: "", review: null, interview: null };

function go(name) { if (location.hash !== `#/${name}`) location.hash = `#/${name}`; else render(); }

const routes = { signin: SignIn, onboarding: Onboarding, bank: Bank, interview: Interview, tailor: Tailor, result: Result };

async function render() {
  const name = (location.hash.replace(/^#\/?/, "").split("?")[0]) || "";
  // The email-login page must run even when signed in (e.g. switching accounts).
  if (name === "email-login") return showView(EmailLogin);
  if (!state.me && name !== "signin") return go("signin");
  if (state.me && (!routes[name] || name === "signin")) return go(state.me.factCount ? "tailor" : "onboarding");
  return showView(routes[name], name);
}

async function showView(viewFn, name = "") {
  $("#nav").hidden = !state.me;
  document.querySelectorAll("#nav [data-route]").forEach((a) =>
    a.classList.toggle("active", a.dataset.route === name || (name === "result" && a.dataset.route === "tailor")));

  const view = $("#view");
  view.replaceChildren(spinner("Loading…"));
  try {
    view.replaceChildren(await viewFn());
  } catch (err) {
    view.replaceChildren(alertBox("error", err.message));
  }
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function refreshMe() {
  try { state.me = await api("GET", "/api/me"); } catch { state.me = null; }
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
  const email = h("input", { type: "email", placeholder: "you@example.com", autocomplete: "email", required: true });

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
      linkForm.replaceChildren(alertBox("ok",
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
    setTimeout(() => go(state.me && state.me.factCount ? "tailor" : "onboarding"), 0);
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
  if (state.review) return reviewScreen();
  const st = status();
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
      const data = await api("POST", "/api/onboarding/extract", { resumeText: ta.value });
      state.review = data;
      render();
    } catch (err) {
      btn.disabled = false;
      st.set("error", err.message);
    }
  } }, "Extract");

  // ---- File upload. Files are read here in the browser; only their text is used.
  //   PDF / Word (.docx) / .txt → text goes into the box to check, then Extract
  //   our CSV template          → straight to review (no AI)
  //   any other CSV             → readable text in the box
  const setText = (t) => { ta.value = t; ta.dispatchEvent(new Event("input")); };
  async function handleFile(file) {
    if (!file) return;
    const kind = fileKind(file.name, file.type);
    st.busy(`Reading ${file.name}…`);
    try {
      if (kind === "csv" || kind === "txt") {
        const content = await readTextUpload(file);
        if (kind === "txt") {
          setText(content);
          return st.set("ok", `Loaded ${file.name}. Check the text, then click Extract.`);
        }
        const rows = parseCsv(content);
        if (!rows.length) return st.set("error", "That CSV is empty.");
        if (isTemplateCsv(rows)) {
          const { review, warnings } = templateCsvToReview(rows);
          state.review = review;
          state.reviewNotice = warnings;
          return render();
        }
        setText(csvToText(rows));
        return st.set("ok", `Converted ${file.name} (${rows.length - 1} rows) to text. Check it, then click Extract.`);
      }
      const { text, pages } = await readResumeFile(file);
      setText(text);
      ta.scrollIntoView({ block: "nearest" });
      const where = pages ? `${pages} page${pages > 1 ? "s" : ""} from ${file.name}` : file.name;
      st.set(text.length > MAX_RESUME ? "warn" : "ok",
        text.length > MAX_RESUME
          ? `Read ${where}, but it's longer than ${MAX_RESUME.toLocaleString()} characters. Trim it below before clicking Extract.`
          : `Read ${where}. Check the text below (fix anything that came out jumbled), then click Extract.`);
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
    h("p", { class: "muted" }, "The AI splits it into roles, facts and skills, copying your wording. You review everything before it's saved."),
    state.me.factCount > 0 && alertBox("warn", "Saving an import replaces your current fact bank."),
    drop,
    h("div", { class: "divider" }, h("span", {}, "or paste the text")),
    h("label", { class: "field" }, ta, counter(ta, MAX_RESUME)),
    h("div", { class: "row" }, btn, h("a", { class: "btn btn-ghost", href: "#/bank" }, "Skip — type it in myself")),
    st,
    h("p", { class: "muted small mt" }, "Keep your work history in a spreadsheet? Fill in our ",
      h("a", { href: "/resume-template.csv", download: "resume-template.csv" }, "CSV template"),
      " and upload it above — it's imported exactly, without the AI."));
}

function reviewScreen() {
  const r = state.review;
  const st = status();
  const flagged = r.facts.filter((f) => f.flags && f.flags.length).length;
  const rerender = () => render();

  const input = (obj, key, label, cls = "") =>
    h("input", { type: "text", value: obj[key] || "", class: cls, "aria-label": label, placeholder: label, oninput: (e) => { obj[key] = e.target.value; } });
  const del = (list, item) => h("button", { class: "btn btn-sm btn-danger", type: "button", "aria-label": "Delete", onclick: () => { list.splice(list.indexOf(item), 1); rerender(); } }, "Delete");

  const factRow = (f) => {
    const preview = h("div", { class: "flag-preview" });
    const showFlags = () => {
      const live = (f.flags || []).filter((n) => numberSpans(f.text).some((s) => s.value === n));
      preview.replaceChildren(...(live.length ? [h("span", { class: "tag tag-warn" }, "Check numbers"), " ", markNumbers(f.text, live)] : []));
    };
    const ta = h("textarea", { rows: 2, value: f.text, "aria-label": `Fact ${f.id}`, oninput: (e) => { f.text = e.target.value; showFlags(); } });
    showFlags();
    return h("div", { class: `item ${f.flags && f.flags.length ? "item-flag" : ""}` },
      h("div", { class: "row" }, h("span", { class: "chip" }, f.id), kindSelect(r.roles, f.kind, (v) => { f.kind = v; }), h("span", { class: "grow" }), del(r.facts, f)),
      preview, ta);
  };

  const skills = h("textarea", { rows: 3, value: r.skills.join(", "), "aria-label": "Skills", oninput: (e) => { r.skills = parseSkills(e.target.value); } });
  const nextId = (list, p) => `${p}${list.reduce((m, x) => Math.max(m, parseInt(String(x.id || "").slice(1), 10) || 0), 0) + 1}`;

  const save = async (btn) => {
    btn.disabled = true;
    st.busy("Saving…");
    try {
      await api("POST", "/api/onboarding/save", r);
      state.review = null;
      state.reviewNotice = null;
      await refreshMe();
      toast("Saved to your fact bank");
      go("bank");
    } catch (err) {
      btn.disabled = false;
      st.set("error", `Couldn't save: ${err.message} — your edits are kept, fix it and try again.`);
    }
  };

  return h("section", { class: "card" },
    journey(2),
    h("h1", {}, "Review before saving"),
    h("p", { class: "muted" }, "Fix anything wrong, delete anything you don't want. Nothing is saved until you click Save."),
    flagged > 0 && alertBox("warn", `${flagged} fact${flagged > 1 ? "s contain" : " contains"} a number that isn't in your pasted resume. Highlighted below — check them.`),
    state.reviewNotice && state.reviewNotice.length > 0 && alertBox("warn",
      h("strong", {}, "Notes from your CSV:"),
      h("ul", { class: "notes" }, state.reviewNotice.map((w) => h("li", {}, w)))),

    h("h2", {}, "Profile"),
    h("div", { class: "grid2" }, input(r.profile, "name", "Name"), input(r.profile, "contact", "Contact line")),

    h("h2", {}, "Roles"),
    r.roles.map((role) => h("div", { class: "item row" }, h("span", { class: "chip" }, role.id), input(role, "title", "Title", "grow"), input(role, "dates", "Dates", "dates"), del(r.roles, role))),
    h("button", { class: "btn btn-sm", type: "button", onclick: () => { r.roles.push({ id: nextId(r.roles, "R"), title: "", dates: "" }); rerender(); } }, "+ Add role"),

    h("h2", {}, "Education"),
    r.education.map((e) => h("div", { class: "item row" }, input(e, "text", "Education", "grow"), input(e, "dates", "Dates", "dates"), del(r.education, e))),
    h("button", { class: "btn btn-sm", type: "button", onclick: () => { r.education.push({ text: "", dates: "" }); rerender(); } }, "+ Add education"),

    h("h2", {}, `Facts (${r.facts.length})`),
    r.facts.map(factRow),
    h("button", { class: "btn btn-sm", type: "button", onclick: () => { r.facts.push({ id: nextId(r.facts, "F"), kind: "G", text: "", flags: [] }); rerender(); } }, "+ Add fact"),

    h("h2", {}, "Skills"),
    h("label", { class: "field" }, skills, h("span", { class: "hint" }, "Comma separated, up to 100.")),

    h("div", { class: "row mt" },
      h("button", { class: "btn btn-primary", onclick: (e) => save(e.currentTarget) }, "Save"),
      h("button", { class: "btn btn-ghost", onclick: () => { if (confirm("Discard this import?")) { state.review = null; state.reviewNotice = null; render(); } } }, "Discard")),
    st);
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
  const showView = () => host.replaceChildren(renderView(showEditor));
  const showEditor = () => { host.replaceChildren(renderEditor(showView)); const f = host.querySelector("input, textarea"); if (f) f.focus(); };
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
      h("p", { class: "fact-text" }, f.text),
      editBtn(edit)),
    (done) => {
      let kind = f.kind;
      const ta = h("textarea", { value: f.text, rows: 3, "aria-label": "Fact" });
      return editorShell({
        fields: [ta, counter(ta, 500), h("label", { class: "field-inline" }, h("span", {}, "Belongs to"), kindSelect(bank.roles, f.kind, (v) => { kind = v; }))],
        onSave: async () => { await api("PUT", `/api/facts/${f.id}`, { text: ta.value, kind }); await reload("Fact saved"); },
        onCancel: done,
        onDelete: async () => { if (!confirmDelete("this fact")) return; await api("DELETE", `/api/facts/${f.id}`); await reload("Fact deleted"); },
      });
    });

  // ---- "+ Add a fact" for a given kind (with the one-time no-number nudge)
  const addFactButton = (kind, label = "Add a fact") => {
    const slot = h("div", {});
    const open = () => {
      const ta = h("textarea", { rows: 3, placeholder: "One concrete thing you did — with real numbers if you have them", "aria-label": "New fact" });
      let k = kind;
      const nudge = createNudge();
      const nudgeSlot = h("div", {});
      ta.addEventListener("input", () => { nudge.reset(); nudgeSlot.replaceChildren(); });
      const save = async () => { await api("POST", "/api/facts", { text: ta.value, kind: k }); await reload("Fact added"); };
      slot.replaceChildren(editorShell({
        fields: [ta, counter(ta, 500), h("label", { class: "field-inline" }, h("span", {}, "Belongs to"), kindSelect(bank.roles, kind, (v) => { k = v; })), nudgeSlot],
        saveLabel: "Add fact",
        onSave: async () => {
          if (nudge.check(ta.value) === "save") return save();
          nudgeSlot.replaceChildren(nudgeBox(() => { nudgeSlot.replaceChildren(); ta.focus(); }, async () => { nudgeSlot.replaceChildren(); await save(); }));
        },
        onCancel: close,
      }));
      ta.focus();
    };
    const close = () => slot.replaceChildren(h("button", { class: "btn btn-ghost btn-sm add-btn", type: "button", onclick: open }, "+ ", label));
    close();
    return slot;
  };

  const factsOf = (kind) => bank.facts.filter((f) => f.kind === kind);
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
        h("div", {}, h("h3", {}, r.title), h("div", { class: "muted small" }, r.dates)),
        editBtn(edit, "Edit job")),
      (done) => {
        const t = h("input", { type: "text", value: r.title, placeholder: "Job title, Company", "aria-label": "Job title and company" });
        const d = h("input", { type: "text", value: r.dates, placeholder: "e.g. Jan 2021 – Present", "aria-label": "Dates" });
        return editorShell({
          fields: [h("div", { class: "grid2" }, t, d)],
          onSave: async () => { await api("PUT", `/api/roles/${r.id}`, { title: t.value, dates: d.value }); await reload("Job saved"); },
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
    const close = () => slot.replaceChildren(h("button", { class: "btn btn-sm add-btn", type: "button", onclick: open }, "+ Add a job"));
    const open = () => {
      const t = h("input", { type: "text", placeholder: "Job title, Company", "aria-label": "Job title and company" });
      const d = h("input", { type: "text", placeholder: "e.g. Jan 2021 – Present", "aria-label": "Dates" });
      slot.replaceChildren(editorShell({
        fields: [h("div", { class: "grid2" }, t, d)], saveLabel: "Add job",
        onSave: async () => { await api("POST", "/api/roles", { title: t.value, dates: d.value }); await reload("Job added"); },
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
    const close = () => slot.replaceChildren(h("button", { class: "btn btn-ghost btn-sm add-btn", type: "button", onclick: open }, "+ Add education"));
    const open = () => {
      const t = h("input", { type: "text", placeholder: "Degree, School", "aria-label": "Education" });
      const d = h("input", { type: "text", placeholder: "e.g. 2016 – 2020", "aria-label": "Dates" });
      slot.replaceChildren(editorShell({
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
  const strays = bank.facts.filter((f) => !bank.roles.some((r) => r.id === f.kind) && !["P", "C", "G"].includes(f.kind));
  append(root, [
    h("section", { class: "card page-head" },
      h("div", {},
        h("h1", {}, "My facts"),
        h("p", { class: "muted" }, `Everything the tailor is allowed to use — ${bank.facts.length} fact${bank.facts.length === 1 ? "" : "s"}. Every resume line must be backed by one of these.`)),
      h("div", { class: "row" },
        h("a", { class: "btn btn-primary", href: "#/interview" }, "+ Add a fact"),
        h("a", { class: "btn", href: "#/tailor" }, "Tailor a resume →"))),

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
    preview.replaceChildren(...(flags.length ? [alertBox("warn",
      h("strong", {}, "Check these numbers: "), `${flags.join(", ")} — they're not in your note or answers. You can still save.`,
      h("div", { class: "flag-preview mt-s" }, markNumbers(ta.value, flags)))] : []));
  };
  ta.addEventListener("input", () => { s.fact = ta.value; nudge.reset(); nudgeSlot.replaceChildren(); showFlags(); });
  showFlags();

  const doSave = async () => {
    nudgeSlot.replaceChildren();
    st.busy("Saving…");
    try {
      const { id } = await api("POST", "/api/facts", { text: ta.value, kind: s.kind });
      await refreshMe();
      state.interview = null;
      $("#view").replaceChildren(h("section", { class: "card" },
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
        nudgeSlot.replaceChildren(nudgeBox(() => { nudgeSlot.replaceChildren(); ta.focus(); }, doSave));
      } }, "Save fact"),
      h("button", { class: "btn btn-ghost", onclick: restart }, "Start over")),
    st);
}

// ---------------------------------------------------------------- tailor
async function Tailor() {
  await refreshMe();
  const u = state.me.usage.tailor;
  const left = Math.max(0, u.limit - u.used);
  const facts = state.me.factCount;
  const st = status();
  const ta = h("textarea", { rows: 12, class: "resume-text", value: state.job, placeholder: "Paste the full job ad here — title, responsibilities and requirements…", "aria-label": "Job description", oninput: (e) => { state.job = e.target.value; } });

  // Rotating progress messages so the wait (up to a minute) feels alive.
  const stages = ["Reading the job ad…", "Finding the key requirements…", "Matching them to your facts…", "Writing tailored lines…", "Checking every line against your facts…"];
  const btn = h("button", { class: "btn btn-primary btn-lg", disabled: left === 0 || !facts, onclick: async () => {
    if (!ta.value.trim()) return st.set("error", "Paste a job description first.");
    if (ta.value.length > MAX_JOB) return st.set("error", `Job description is too long (max ${MAX_JOB.toLocaleString()} characters).`);
    btn.disabled = true;
    let n = 0;
    st.busy(stages[0]);
    const timer = setInterval(() => { n = Math.min(n + 1, stages.length - 1); st.busy(stages[n]); }, 5000);
    try {
      state.result = await api("POST", "/api/tailor", { jobDescription: ta.value });
      go("result");
    } catch (err) { btn.disabled = false; st.set("error", err.message); } finally { clearInterval(timer); }
  } }, "Tailor my resume");

  return h("div", {},
    h("section", { class: "card" },
      h("h1", {}, "Tailor to a job"),
      h("ol", { class: "how-steps" },
        h("li", {}, h("strong", {}, "Paste a job ad")),
        h("li", {}, h("strong", {}, "AI matches it to your facts")),
        h("li", {}, h("strong", {}, "Every line is checked"), h("span", { class: "muted small" }, " — nothing invented gets through"))),
      !facts
        ? alertBox("warn", "You don't have any facts yet. ", h("a", { href: "#/onboarding" }, "Import your resume"), " first — it takes a minute.")
        : h("p", { class: "muted small" }, `Using your ${facts} fact${facts === 1 ? "" : "s"}. `, h("a", { href: "#/bank" }, "Review them")),
      h("label", { class: "field" }, ta, counter(ta, MAX_JOB)),
      h("div", { class: "row" }, btn,
        h("span", { class: `muted small ${left === 0 ? "text-bad" : ""}` },
          left === 0 ? `You've used all ${u.limit} tailors for today — they reset at midnight UTC.` : `${left} of ${u.limit} tailors left today`)),
      st));
}

// ---------------------------------------------------------------- result
async function Result() {
  const r = state.result;
  if (!r) {
    return h("section", { class: "card empty-state" },
      h("h1", {}, "No tailored resume yet"),
      h("p", { class: "muted" }, "Results aren't saved, so they disappear when you reload the page."),
      h("a", { class: "btn btn-primary", href: "#/tailor" }, "Tailor a resume"));
  }
  // Fact texts, so "Show sources" can show what each line is based on.
  const bank = await api("GET", "/api/bank").catch(() => ({ facts: [] }));
  const factText = new Map(bank.facts.map((f) => [f.id, f.text]));

  const st = status();
  const resume = h("article", { class: "resume hide-sources", "aria-label": "Tailored resume" });
  const sources = (l) => h("span", { class: "sources" },
    l.facts.map((f) => h("span", { class: "source" }, "Source: ", factText.get(f) || f)));
  const line = (l) => [
    l.text,
    l.reverted && h("span", { class: "tag tag-warn", title: "The AI changed a number, so your original wording is used instead" }, "original wording"),
    sources(l),
  ];
  const id = r.identity;
  append(resume, [
    h("header", {}, h("h2", { class: "r-name" }, id.name || "Your name"), h("p", { class: "r-contact" }, id.contact)),
    r.summary.length > 0 && [h("h3", {}, "Summary"), r.summary.map((l) => h("p", {}, line(l)))],
    r.roles.length > 0 && [h("h3", {}, "Experience"), r.roles.map((role) => h("div", { class: "r-role" },
      h("div", { class: "r-head" }, h("strong", {}, role.title), h("span", {}, role.dates)),
      role.bullets.length ? h("ul", {}, role.bullets.map((b) => h("li", {}, line(b)))) : null))],
    r.projects.length > 0 && [h("h3", {}, "Projects"), h("ul", {}, r.projects.map((l) => h("li", {}, line(l))))],
    r.certifications.length > 0 && [h("h3", {}, "Certifications"), h("ul", {}, r.certifications.map((l) => h("li", {}, line(l))))],
    id.education.length > 0 && [h("h3", {}, "Education"), id.education.map((e) => h("div", { class: "r-head" }, h("span", {}, e.text), h("span", {}, e.dates)))],
    r.skills.length > 0 && [h("h3", {}, "Skills"), r.skills.map((g) => h("p", {}, g.group && h("strong", {}, `${g.group}: `), g.items.join(", ")))],
  ]);

  const addFactFor = (need) => {
    state.interview = null;
    state.interviewSeed = `${need}: `;
    go("interview");
  };
  const STATUS_TEXT = { match: "Match", partial: "Partial", gap: "Gap" };
  const i = r.integrity;
  const gaps = r.requirements.filter((q) => q.status === "gap").length;

  return h("div", {},
    h("div", { class: "row back-row" },
      h("a", { class: "btn btn-ghost btn-sm", href: "#/tailor" }, "← Tailor another job")),

    h("section", { class: "card score-card" },
      h("div", { class: `score ${r.fitScore === null ? "na" : ""}`, role: "img", "aria-label": `Fit score ${formatScore(r.fitScore)}` }, formatScore(r.fitScore)),
      h("div", {},
        h("h1", {}, r.job ? `Your fit for ${r.job}` : "Your fit"),
        h("p", { class: "muted small" }, r.fitScore === null
          ? "No requirements were detected in this job description."
          : `${r.requirements.filter((q) => q.status === "match").length} matched, ${r.requirements.filter((q) => q.status === "partial").length} partly matched, ${gaps} not covered by your facts.`),
        h("ul", { class: "integrity-legend" },
          h("li", {}, h("span", { class: "dot ok" }), h("strong", {}, `${i.verified} verified`), " — backed by your facts"),
          h("li", {}, h("span", { class: "dot warn" }), h("strong", {}, `${i.reverted} kept in your original wording`), " — the AI changed a number"),
          h("li", {}, h("span", { class: "dot bad" }), h("strong", {}, `${i.dropped} removed`), " — not backed by any fact")),
        i.removedSkills.length > 0 && h("p", { class: "muted small" }, `Skills removed because they're not in your list: ${i.removedSkills.join(", ")}`))),

    h("section", { class: "card" },
      h("h2", {}, "What the job asks for"),
      gaps > 0 && h("p", { class: "muted small" }, "Gaps aren't a dead end: if you have relevant experience that isn't in your facts yet, add it and tailor again."),
      r.requirements.length
        ? h("ul", { class: "req-list" }, r.requirements.map((q) => h("li", { class: `req req-${q.status}` },
            h("span", { class: `status s-${q.status}` }, STATUS_TEXT[q.status] || q.status),
            h("div", { class: "req-body" },
              h("div", { class: "req-need" }, q.need),
              q.note && h("div", { class: "muted small" }, q.note),
              q.facts.length > 0 && h("div", { class: "req-evidence small" }, "Based on: ", q.facts.map((f) => factText.get(f) || f).join(" · "))),
            q.status !== "match" && h("button", { class: "btn btn-sm", type: "button", onclick: () => addFactFor(q.need) }, "+ Add a fact"))))
        : h("p", { class: "muted" }, "No requirements detected.")),

    h("section", { class: "card" },
      h("div", { class: "toolbar sticky-toolbar" },
        h("label", { class: "toggle" }, h("input", { type: "checkbox", onchange: (e) => resume.classList.toggle("hide-sources", !e.target.checked) }), " Show sources"),
        h("span", { class: "grow" }),
        h("button", { class: "btn", onclick: async () => {
          try {
            await navigator.clipboard.writeText(resumeToText(r, !resume.classList.contains("hide-sources")));
            toast("Copied to clipboard");
          } catch { st.set("error", "Your browser blocked copying. Select the resume text and copy it manually."); }
        } }, "Copy text"),
        h("button", { class: "btn btn-primary", onclick: async () => {
          try {
            downloadBlob(await buildDocx(r), `${(id.name || "resume").replace(/[^\w-]+/g, "_")}_tailored.docx`);
            toast("Downloaded your .docx");
          } catch { st.set("error", "Couldn't create the .docx file. Try Copy text instead."); }
        } }, "Download .docx")),
      st,
      resume,
      h("p", { class: "muted small mt" }, `Integrity: ${integrityLine(i)}. This result isn't saved — copy or download it before you leave.`)));
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** .docx built entirely in the browser with the vendored docx library. */
function buildDocx(r) {
  const d = window.docx;
  if (!d) throw new Error("docx library missing");
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, TabStopType } = d;
  const id = r.identity;
  const kids = [
    new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun(id.name || "")] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun(id.contact || "")] }),
  ];
  const head = (t) => kids.push(new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 240 }, children: [new TextRun(t)] }));
  const bullet = (t) => kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(t)] }));
  const two = (a, b, bold) => kids.push(new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: 9000 }], children: [new TextRun({ text: a, bold }), new TextRun(`\t${b}`)] }));
  if (r.summary.length) { head("Summary"); kids.push(new Paragraph({ children: [new TextRun(r.summary.map((l) => l.text).join(" "))] })); }
  if (r.roles.length) { head("Experience"); r.roles.forEach((x) => { two(x.title, x.dates, true); x.bullets.forEach((b) => bullet(b.text)); }); }
  if (r.projects.length) { head("Projects"); r.projects.forEach((l) => bullet(l.text)); }
  if (r.certifications.length) { head("Certifications"); r.certifications.forEach((l) => bullet(l.text)); }
  if (id.education.length) { head("Education"); id.education.forEach((e) => two(e.text, e.dates, false)); }
  if (r.skills.length) {
    head("Skills");
    r.skills.forEach((g) => kids.push(new Paragraph({ children: [...(g.group ? [new TextRun({ text: `${g.group}: `, bold: true })] : []), new TextRun(g.items.join(", "))] })));
  }
  return Packer.toBlob(new Document({ sections: [{ children: kids }] }));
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
        "Only your fact bank is stored. Pasted resumes, job descriptions and tailored resumes are never saved. ",
        `Accounts unused for ${me.inactiveDays} days are deleted automatically. `,
        h("a", { href: "/privacy", target: "_blank", rel: "noopener" }, "Privacy policy"))),

    h("section", { class: "card" },
      h("h2", {}, "Download my data"),
      h("p", { class: "muted" }, "Get a copy of everything stored about you, as a JSON file."),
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
      h("p", {}, "Permanently deletes your account, profile, roles, education, facts, skills and usage history. This can't be undone. Consider downloading your data first."),
      h("div", { class: "row" }, confirmBox, delBtn)),
    st);
}

function signedOut() {
  state.me = null; state.result = null; state.review = null; state.interview = null; state.job = "";
  go("signin");
}

// ---------------------------------------------------------------- admin (is_admin only)
async function Admin() {
  if (!state.me || !state.me.isAdmin) {
    return h("section", { class: "card empty-state" }, h("h1", {}, "Not allowed"), h("p", { class: "muted" }, "This page is for admins only."));
  }
  const [sum, cfg, fb] = await Promise.all([api("GET", "/api/admin/summary"), api("GET", "/api/admin/config"), api("GET", "/api/admin/feedback")]);
  const st = status();
  const ai = sum.ai;
  const pct = ai.pct_of_quota ?? 0;
  const fmt = (n, d = 0) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: d });
  const reload = async (msg) => { const fresh = await Admin(); $("#view").replaceChildren(fresh); if (msg) toast(msg); };
  const save = async (key, value) => {
    try { await api("PUT", "/api/admin/config", { key, value }); await reload(`${key} saved`); } catch (err) { st.set("error", err.message); }
  };

  // Plain-English help for each setting; the common ones are listed first.
  const SETTING_HELP = {
    generation_enabled: ["Kill switch", "false pauses every AI feature (import, interview, tailor). Users see a maintenance message; everything else keeps working."],
    ai_provider: ["Which AI answers", "anthropic = Claude (better, paid, capped by the monthly budget). workers-ai = the free Cloudflare AI only. Claude automatically falls back to the free AI if it's down or the budget is used up."],
    monthly_budget_usd: ["Claude monthly budget (USD)", "When Claude spending this month reaches this, the site switches to the free AI until the 1st (UTC). Emails at the usage-alert % and at 100%. Keep the Anthropic console spend limit at or above this."],
    plan_limits: ["Daily caps per person", "tailor_per_day = resumes tailored; ai_per_day = imports and interview steps. Over the cap, users see \"try again tomorrow\"."],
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
