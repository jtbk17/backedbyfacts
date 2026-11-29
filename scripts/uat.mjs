// Whole-site UAT against the local build (fake AI, in-memory database; nothing
// leaves the machine except a status check of external links on public pages).
// Run: npm run uat   → uat-output/uat-report.txt
import { chromium } from "playwright-core";
import { startServer } from "../test/e2e/server.mjs";
import { seedBank } from "../test/helpers.js";
import { writeFileSync, mkdirSync } from "node:fs";

const OUT = process.argv[2] || "uat-output";
mkdirSync(OUT, { recursive: true });
const issues = [];
const note = (where, what) => issues.push(`${where}: ${what}`);
const srv = await startServer();
srv.env.TAILOR_DAILY_LIMIT = "30";
let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch {} }

// Shared page checks ------------------------------------------------------
async function checkPage(page, where, width, { publicPage }) {
  const r = await page.evaluate((publicPage) => {
    const out = {};
    out.h1 = document.querySelectorAll("h1").length;
    out.sideScroll = document.documentElement.scrollWidth;
    const text = document.body.innerText;
    out.stray = (text.match(/\b(null|undefined|NaN|\[object Object\])\b/g) || []).slice(0, 3);
    out.brokenImgs = [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.getAttribute("src"));
    out.noAlt = [...document.images].filter((i) => !i.hasAttribute("alt")).map((i) => i.getAttribute("src"));
    const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || (el.id && document.querySelector(`label[for="${el.id}"]`)) || el.closest("label") || el.getAttribute("title"));
    out.unlabelled = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter((el) => !label(el) && el.offsetParent !== null).map((el) => el.outerHTML.slice(0, 90));
    out.namelessButtons = [...document.querySelectorAll("button, a[href]")].filter((el) => el.offsetParent !== null && !(el.textContent.trim() || el.getAttribute("aria-label") || el.querySelector("img[alt]:not([alt=''])"))).map((el) => el.outerHTML.slice(0, 90));
    out.badAnchors = [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href")).filter((h) => h.length > 1 && !h.startsWith("#/") && !document.getElementById(decodeURIComponent(h.slice(1))));
    if (publicPage) {
      out.title = document.title;
      out.desc = document.querySelector('meta[name="description"]')?.content || "";
      out.canonical = document.querySelector('link[rel="canonical"]')?.href || "";
      out.ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => { try { JSON.parse(s.textContent); return "ok"; } catch { return "bad"; } });
    }
    return out;
  }, publicPage);
  if (r.h1 !== 1) note(where, `${r.h1} h1 headings`);
  if (r.sideScroll > width) note(where, `sideways scroll (${r.sideScroll}px > ${width})`);
  if (r.stray.length) note(where, `stray text: ${r.stray.join(", ")}`);
  if (r.brokenImgs.length) note(where, `broken images: ${r.brokenImgs.join(", ")}`);
  if (r.noAlt.length) note(where, `images without alt: ${r.noAlt.join(", ")}`);
  if (r.unlabelled.length) note(where, `unlabelled fields: ${r.unlabelled.join(" | ")}`);
  if (r.namelessButtons.length) note(where, `buttons/links with no name: ${r.namelessButtons.join(" | ")}`);
  if (r.badAnchors.length) note(where, `in-page links to missing ids: ${r.badAnchors.join(", ")}`);
  if (publicPage) {
    if (!r.title || r.title.length > 60) note(where, `title length ${r.title.length}`);
    if (r.desc.length < 50 || r.desc.length > 160) note(where, `description length ${r.desc.length}`);
    if (r.ld.includes("bad")) note(where, "invalid JSON-LD");
  }
  return r;
}
function watch(page, where) {
  page.on("pageerror", (e) => note(where(), `script error: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/googletagmanager|google-analytics|net::ERR_FAILED|ERR_BLOCKED/.test(m.text())) note(where(), `console error: ${m.text().slice(0, 140)}`); });
  page.on("requestfailed", (req) => { if (!/google/.test(req.url())) note(where(), `request failed: ${req.url()} ${req.failure()?.errorText}`); });
  page.on("response", (res) => { if (res.status() >= 400 && !res.url().includes("/api/") && !/\/nope|no-such/.test(res.url())) note(where(), `HTTP ${res.status()} ${res.url()}`); });
}

// 1. Public pages ----------------------------------------------------------
const visited = new Set();
const queue = ["/"];
const pub = [];
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/google/, (r) => r.abort());
  await ctx.addCookies([{ name: "bbf_consent", value: "denied", url: srv.url }]);
  const page = await ctx.newPage();
  let cur = "";
  watch(page, () => `[public desktop] ${cur}`);
  while (queue.length) {
    const path = queue.shift();
    if (visited.has(path)) continue;
    visited.add(path);
    cur = path;
    const res = await page.goto(srv.url + path);
    if (!res || res.status() !== 200) { note(path, `status ${res && res.status()}`); continue; }
    const ct = res.headers()["content-type"] || "";
    if (!ct.includes("text/html")) continue;
    pub.push(path);
    const r = await checkPage(page, `[public desktop] ${path}`, 1280, { publicPage: true });
    if (r.canonical && new URL(r.canonical).pathname !== path) note(path, `canonical ${r.canonical}`);
    const links = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")));
    for (const h of links) {
      if (!h || h.startsWith("#") || h.startsWith("mailto:") || /^https?:/.test(h) || h.startsWith("/app") || /\.[a-z0-9]+$/i.test(h.split("#")[0])) continue; // files are checked in section 3
      const p = h.split("#")[0].split("?")[0];
      if (!visited.has(p) && !queue.includes(p)) queue.push(p);
    }
  }
  await ctx.close();
}
for (const [label, width, scheme] of [["phone light", 375, "light"], ["phone dark", 360, "dark"]]) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme });
  await ctx.route(/google/, (r) => r.abort());
  await ctx.addCookies([{ name: "bbf_consent", value: "denied", url: srv.url }]);
  const page = await ctx.newPage();
  let cur = "";
  watch(page, () => `[public ${label}] ${cur}`);
  for (const path of pub) {
    cur = path;
    await page.goto(srv.url + path);
    await checkPage(page, `[public ${label}] ${path}`, width, { publicPage: true });
  }
  await ctx.close();
}
// external links on public pages (status only)
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const ext = new Set();
  for (const path of pub) { await page.goto(srv.url + path); for (const h of await page.evaluate(() => [...document.querySelectorAll('a[href^="http"]')].map((a) => a.href))) ext.add(h); }
  await ctx.close();
  for (const u of ext) {
    if (u.startsWith(srv.url)) continue;
    try { const r = await fetch(u, { method: "GET", redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; LinkCheck/1.0)" } }); if (r.status >= 400) note("[external link]", `${r.status} ${u}`); }
    catch (e) { note("[external link]", `failed ${u}`); }
  }
  writeFileSync(`${OUT}/uat-external.txt`, [...ext].join("\n"));
}

// 2. App screens -------------------------------------------------------------
const text = (input) => (input.messages || []).map((m) => m.content).join("\n");
srv.ai.reply = (model, input) => {
  if (/You read a job posting/.test(text(input))) return { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL", "Python"], nice_to_have_skills: [], responsibilities: ["Build dashboards for the sales team"], keywords: [] };
  if (/structured JSON/.test(text(input))) return { profile: { name: "", contact: "" }, roles: [], education: [], facts: [], skills: [] };
  const facts = [...text(input).matchAll(/^(F\d+) \[(R\d+)[^\]]*\]: (.*)$/gm)];
  return { summary: [], roles: [{ role: "R1", bullets: facts.map((m) => ({ text: m[3].replace(/ \{skills:.*$/, ""), kind: "claim", facts: [m[1]] })) }], projects: [], certifications: [], skills: [{ group: "Skills", items: ["SQL"] }], coverage: [{ responsibility: "Build dashboards for the sales team", facts: ["F1"] }] };
};
for (const [label, width] of [["phone", 375], ["desktop", 1280]]) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.route(/google/, (r) => r.abort());
  const page = await ctx.newPage();
  page.on("dialog", (d) => d.accept());
  let cur = "";
  watch(page, () => `[app ${label}] ${cur}`);
  const email = `uat-${label}@example.com`;
  // new user, empty account
  cur = "#/signin";
  await page.goto(srv.url + "/app#/signin");
  await page.getByRole("button", { name: "Dev sign in" }).waitFor();
  await checkPage(page, `[app ${label}] signin`, width, { publicPage: false });
  const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
  await form.locator("input").fill(email);
  await form.getByRole("button", { name: "Dev sign in" }).click();
  await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
  for (const r of ["onboarding", "bank", "review", "interview", "tailor", "tracker", "account"]) {
    cur = `#/${r} (empty account)`;
    await page.goto(srv.url + `/app#/${r}`); await page.waitForTimeout(400);
    await checkPage(page, `[app ${label}] ${cur}`, width, { publicPage: false });
  }
  // account with data
  srv.env.DB.raw.prepare("UPDATE users SET is_admin = 1 WHERE email = ?").run(email);
  await seedBank(srv.env.DB, email, {
    profile: { name: "Uat Tester", location: "Singapore" },
    roles: [{ id: "R1", title: "Data Analyst", org: "Acme", dates: "2022 – Present" }],
    education: [{ text: "BSc, NUS", dates: "2021" }],
    facts: [{ kind: "R1", text: "Wrote SQL to clean 2 years of sales data", skills: ["SQL"] }, { kind: "R1", text: "Improved the weekly report" }, { kind: "P", text: "Built a bot used by 120 classmates", confidence: "needs_review" }],
    skills: ["SQL"],
  });
  for (const r of ["bank", "review", "interview", "account", "admin"]) {
    cur = `#/${r}`;
    await page.goto(srv.url + `/app#/${r}`); await page.waitForTimeout(500);
    await checkPage(page, `[app ${label}] ${cur}`, width, { publicPage: false });
  }
  cur = "#/tailor → resume";
  await page.goto(srv.url + "/app#/tailor");
  await page.getByRole("textbox", { name: "Job description" }).fill("Data Analyst at Kopi Co. SQL and Python needed. Build dashboards for the sales team.");
  await page.getByRole("button", { name: "Tailor my resume" }).click();
  await page.waitForURL((u) => u.hash.startsWith("#/resume/"), { timeout: 20000 });
  await page.waitForTimeout(500);
  await checkPage(page, `[app ${label}] resume page`, width, { publicPage: false });
  await page.locator(".line").first().getByRole("button").first().click();
  await checkPage(page, `[app ${label}] resume page, line open`, width, { publicPage: false });
  const missing = page.getByRole("button", { name: "Yes, I have" }).first();
  if (await missing.count()) { await missing.click(); await checkPage(page, `[app ${label}] gap finder open`, width, { publicPage: false }); }
  const pdf = page.getByRole("region", { name: "Download" }).getByRole("button", { name: "Download PDF" });
  if (await pdf.isEnabled()) {
    const [d] = await Promise.all([page.waitForEvent("download"), pdf.click()]);
    if (!/\.pdf$/.test(d.suggestedFilename())) note(`[app ${label}]`, `PDF download name ${d.suggestedFilename()}`);
    const [w] = await Promise.all([page.waitForEvent("download"), page.getByRole("region", { name: "Download" }).getByRole("button", { name: "Download Word" }).click()]);
    if (!/\.docx$/.test(w.suggestedFilename())) note(`[app ${label}]`, `Word download name ${w.suggestedFilename()}`);
  } else note(`[app ${label}] resume page`, "download disabled on a clean resume");
  cur = "#/tracker (with a card)";
  await page.goto(srv.url + "/app#/tracker"); await page.waitForTimeout(500);
  await checkPage(page, `[app ${label}] ${cur}`, width, { publicPage: false });
  await page.getByRole("button", { name: "+ Add a job" }).click();
  await checkPage(page, `[app ${label}] tracker add form`, width, { publicPage: false });
  for (const r of ["outcome?t=" + "0".repeat(64) + "&a=interview", "unsubscribe?t=" + "0".repeat(64)]) {
    cur = `#/${r.split("?")[0]}`;
    await page.goto(srv.url + `/app#/${r}`); await page.waitForTimeout(600);
    await checkPage(page, `[app ${label}] ${cur}`, width, { publicPage: false });
  }
  await page.screenshot({ path: `${OUT}/uat-${label}-last.png` });
  await ctx.close();
}

// 3. Downloads ----------------------------------------------------------------
for (const f of ["ats-resume-template", "one-page-resume-template", "fresh-graduate-resume-template", "career-change-resume-template"]) {
  for (const ext of ["pdf", "docx"]) {
    const r = await fetch(`${srv.url}/downloads/${f}.${ext}`);
    const b = new Uint8Array(await r.arrayBuffer());
    const ok = r.status === 200 && (ext === "pdf" ? String.fromCharCode(...b.slice(0, 4)) === "%PDF" : b[0] === 0x50 && b[1] === 0x4b);
    if (!ok) note("[downloads]", `${f}.${ext} status ${r.status} size ${b.length}`);
  }
}

await browser.close(); await srv.close();
writeFileSync(`${OUT}/uat-report.txt`, `Public pages: ${pub.length}\n${pub.join("\n")}\n\nISSUES (${issues.length}):\n${[...new Set(issues)].join("\n")}\n`);
console.log(`public pages: ${pub.length}; issues: ${new Set(issues).size}`);
