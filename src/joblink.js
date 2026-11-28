// Read a job posting from a link (Phase 2b, R12.2; owner decision D2).
//
// Supported: MyCareersFuture (public job data feed), Greenhouse and Lever
// (public job feeds), and any page with JobPosting structured data or enough
// readable text. Never fetched: LinkedIn (its terms forbid automated reading)
// and JobStreet (it blocks automated requests).
//
// Safety (AT-2.25): only http/https on the default port; the host must be a
// public-looking name, never an IP address or a local/internal name; at most
// 3 redirects, each checked again; 5-second timeout; 2 MB cap; no cookies or
// credentials are sent. Cloudflare Workers can't reach private networks
// anyway; these checks make sure we never even try.
// The fetched text is untrusted job text, exactly like pasted text.

import { ApiError } from "./http.js";

export const UNREADABLE = "This site doesn't let us read it. Copy the job text and paste it here instead.";
export const TIMEOUT_MS = 5000;
export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECTS = 3;
export const MAX_TEXT = 20000;
const MIN_TEXT = 300;

const BLOCKED_SITES = [/(^|\.)linkedin\.com$/, /(^|\.)lnkd\.in$/, /(^|\.)jobstreet\.com(\.[a-z]{2})?$/, /(^|\.)jobsdb\.com$/];
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|example|invalid|arpa)$/;

const unreadable = (reason) => new ApiError(422, "link_unreadable", UNREADABLE, { reason });

/**
 * Throws link_unreadable unless `raw` is a link we are willing to fetch.
 * Returns the parsed URL.
 */
export function checkJobUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { throw unreadable("not_a_link"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw unreadable("scheme");
  if (u.username || u.password) throw unreadable("credentials");
  if (u.port !== "") throw unreadable("port");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (/^\[.*\]$/.test(host) || host.includes(":")) throw unreadable("ip_address");     // IPv6 literal
  if (!host.includes(".")) throw unreadable("local_host");
  if (/^[\d.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) throw unreadable("ip_address"); // IPv4 / numeric tricks
  if (LOCAL_NAMES.test(host)) throw unreadable("local_host");
  if (BLOCKED_SITES.some((re) => re.test(host))) throw unreadable("blocked_site");
  return u;
}

/** Which reader a link goes to: { site, api? } */
export function siteOf(u) {
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  if (/(^|\.)mycareersfuture\.gov\.sg$/.test(host)) {
    const m = /([0-9a-f]{32})\/?$/i.exec(path);
    if (m) return { site: "mycareersfuture", api: `https://api.mycareersfuture.gov.sg/v2/jobs/${m[1].toLowerCase()}` };
  }
  if (/^(boards|job-boards)\.greenhouse\.io$/.test(host)) {
    const m = /^\/([\w-]+)\/jobs\/(\d+)/.exec(path);
    if (m) return { site: "greenhouse", api: `https://boards-api.greenhouse.io/v1/boards/${m[1]}/jobs/${m[2]}` };
  }
  if (host === "jobs.lever.co") {
    const m = /^\/([\w.-]+)\/([0-9a-f-]{36})/i.exec(path);
    if (m) return { site: "lever", api: `https://api.lever.co/v0/postings/${m[1]}/${m[2]}`, company: m[1] };
  }
  return { site: "page" };
}

// ---------------------------------------------------------------- fetching

/** Fetch with manual, re-checked redirects, a timeout and a size cap. */
export async function safeFetch(rawUrl, fetcher = fetch, accept = "text/html,application/json") {
  let url = checkJobUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; ; hop++) {
      let res;
      try {
        res = await fetcher(url.toString(), {
          method: "GET", redirect: "manual", signal: controller.signal,
          headers: { accept, "user-agent": "BackedByFacts-JobReader/1.0 (+https://backedbyfacts.com)" },
        });
      } catch {
        throw unreadable(controller.signal.aborted ? "timeout" : "network");
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= MAX_REDIRECTS) throw unreadable("too_many_redirects");
        url = checkJobUrl(new URL(res.headers.get("location"), url).toString());
        continue;
      }
      if (!res.ok) throw unreadable(`status_${res.status}`);
      const len = Number(res.headers.get("content-length") || 0);
      if (len > MAX_BYTES) throw unreadable("too_big");
      const type = (res.headers.get("content-type") || "").toLowerCase();
      if (!/text\/html|application\/(ld\+)?json|application\/xhtml|text\/plain/.test(type)) throw unreadable("not_a_page");
      return { url, type, body: await readCapped(res, controller) };
    }
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res, controller) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const t = await res.text();
    if (t.length > MAX_BYTES) throw unreadable("too_big");
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    let r;
    try { r = await reader.read(); } catch { throw unreadable(controller.signal.aborted ? "timeout" : "network"); }
    if (r.done) break;
    size += r.value.byteLength;
    if (size > MAX_BYTES) { try { await reader.cancel(); } catch { /* ignore */ } throw unreadable("too_big"); }
    chunks.push(r.value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(all);
}

// ---------------------------------------------------------------- HTML → text

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", hellip: "…" };
export function decodeEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Readable text from HTML: drops scripts, styles, nav/header/footer; blocks become lines. */
export function htmlToText(html) {
  return decodeEntities(String(html || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|nav|header|footer|form|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|section|article|h[1-6]|ul|ol|tr|table|main|aside|dd|dt|dl|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The first JobPosting in a page's JSON-LD blocks, or null. */
export function jobPostingFromHtml(html) {
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const x = stack.pop();
      if (Array.isArray(x)) { stack.push(...x); continue; }
      if (!x || typeof x !== "object") continue;
      const t = x["@type"];
      if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) return x;
      if (x["@graph"]) stack.push(x["@graph"]);
    }
  }
  return null;
}

const clip = (t) => String(t || "").trim().slice(0, MAX_TEXT);
const orgName = (o) => (typeof o === "string" ? o : o && typeof o === "object" ? o.name || "" : "");

// ---------------------------------------------------------------- readers

/**
 * Read a job from a link. Returns { text, title, company, site }.
 * Throws link_unreadable (422) with the "copy and paste" message on any failure.
 */
export async function readJobLink(rawUrl, fetcher = fetch) {
  const u = checkJobUrl(rawUrl);
  const s = siteOf(u);
  const json = async (api) => {
    const r = await safeFetch(api, fetcher, "application/json");
    try { return JSON.parse(r.body); } catch { throw unreadable("bad_json"); }
  };
  let out;
  if (s.site === "mycareersfuture") {
    const j = await json(s.api);
    out = { title: j.title, company: orgName(j.postedCompany) || orgName(j.hiringCompany), text: htmlToText(j.description) };
  } else if (s.site === "greenhouse") {
    const j = await json(s.api);
    out = { title: j.title, company: "", text: htmlToText(decodeEntities(j.content)) };
  } else if (s.site === "lever") {
    const j = await json(s.api);
    const lists = (Array.isArray(j.lists) ? j.lists : []).map((l) => `${l.text || ""}\n${htmlToText(l.content)}`).join("\n\n");
    out = { title: j.text, company: s.company, text: [j.descriptionPlain || htmlToText(j.description), lists, j.additionalPlain || ""].filter(Boolean).join("\n\n") };
  } else {
    const page = await safeFetch(u.toString(), fetcher);
    const jp = /html|xhtml/.test(page.type) ? jobPostingFromHtml(page.body) : null;
    if (jp && jp.description) out = { title: jp.title, company: orgName(jp.hiringOrganization), text: htmlToText(jp.description) };
    else out = { title: "", company: "", text: /html|xhtml/.test(page.type) ? htmlToText(page.body) : page.body };
  }
  const text = clip(out.text);
  if (text.length < MIN_TEXT) throw unreadable("too_little_text");
  return { text, title: String(out.title || "").trim().slice(0, 120), company: String(out.company || "").trim().slice(0, 120), site: s.site };
}
