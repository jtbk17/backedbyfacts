// Phase 2 browser tests: the tailor page and the resume page, with a fake AI.
// AT-2.16 (progress, < 20 s), AT-2.17 (flag blocks export; fix/override),
// AT-2.18 (stale + Re-check), AT-2.19 (Backed by), AT-2.21 (gap finder),
// AT-2.22 (PDF text in reading order), AT-2.23 (Report this line),
// AT-2.24 (sign-up → exported resume < 5 min), AT-X.4 (375 px), AT-X.5 (keyboard).

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { seedBank } from "../helpers.js";
import { clearConfigCache } from "../../src/config.js";

const RECORDED = JSON.parse(readFileSync(new URL("../fixtures/sg_fresh_grad.extraction.json", import.meta.url), "utf8"));
const RESUME_PDF = fileURLToPath(new URL("../fixtures/sg_fresh_grad.pdf", import.meta.url));
const WIDTH = 375;
let browser, srv, page;

async function launch() {
  for (const channel of ["chrome", "msedge"]) {
    try { return await chromium.launch({ channel, headless: true, timeout: 30_000 }); } catch { /* next */ }
  }
  throw new Error("No installed Chrome or Edge found for the e2e tests.");
}

beforeAll(async () => { browser = await launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });
beforeEach(async () => {
  clearConfigCache();
  srv = await startServer();
  srv.env.TAILOR_DAILY_LIMIT = "30";
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 800 }, acceptDownloads: true });
  page = await context.newPage();
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => { throw e; });
});
afterEach(async () => { await page?.context().close(); await srv?.close(); });

const rows = (sql, ...args) => srv.env.DB.raw.prepare(sql).all(...args);
const visible = (locator, timeout = 10_000) => expect.poll(() => locator.isVisible(), { timeout }).toBe(true);
const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);

async function signIn(email) {
  await page.goto(srv.url + "/app#/signin");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
  await form.locator("input").fill(email);
  await form.getByRole("button", { name: "Dev sign in" }).click();
  await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
}

// ---------------------------------------------------------------- fake AI

const text = (input) => (input.messages || []).map((m) => m.content).join("\n");
/** An honest answer built from the facts in the prompt: every fact copied as its own line. */
function honest(input) {
  const facts = [...text(input).matchAll(/^(F\d+) \[(R\d+|P|C|G)[^\]]*\]: (.*)$/gm)].map((m) => ({ id: m[1], kind: m[2], text: m[3].replace(/ \[metrics:.*$/, "").replace(/ \{skills:.*$/, "") }));
  const byRole = new Map();
  for (const f of facts.filter((x) => /^R/.test(x.kind))) byRole.set(f.kind, [...(byRole.get(f.kind) || []), { text: f.text, kind: "claim", facts: [f.id] }]);
  const responsibilities = [...text(input).matchAll(/^- (.*)$/gm)].map((m) => m[1]);
  return {
    summary: [{ text: "Keen to bring a careful, data-driven approach", kind: "boilerplate", facts: [] }],
    roles: [...byRole].map(([role, bullets]) => ({ role, bullets })),
    projects: facts.filter((f) => f.kind === "P").map((f) => ({ text: f.text, kind: "claim", facts: [f.id] })),
    certifications: facts.filter((f) => f.kind === "C").map((f) => ({ text: f.text, kind: "claim", facts: [f.id] })),
    skills: [{ group: "Skills", items: [...text(input).matchAll(/^Skills list: (.*)$/gm)].flatMap((m) => m[1].split(", ")).filter((s) => s !== "(none)") }],
    coverage: responsibilities.map((r) => ({ responsibility: r, facts: facts.slice(0, 1).map((f) => f.id) })),
  };
}
const isParse = (input) => /You read a job posting/.test(text(input));
function fakeAi({ parsed, extra = () => ({}), delayMs = 0 } = {}) {
  return async (model, input) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (/convert a resume into structured JSON/.test(text(input))) return RECORDED;
    if (isParse(input)) return parsed || { title: "Data Analyst", company: "Straits Insights", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: ["Build dashboards for the sales team"], keywords: [] };
    const out = honest(input);
    const more = extra(out);
    return { ...out, ...more };
  };
}

const JD = `Data Analyst at Straits Insights
You will build dashboards for the sales team and write SQL.
Requirements: SQL, Google Analytics. Python is a plus.`;

async function seedJane() {
  await seedBank(srv.env.DB, "jane@example.com", {
    profile: { name: "Jane Tan", location: "Singapore", phone: "+65 9123 4567" },
    roles: [{ id: "R1", title: "Data Analyst", org: "Acme", dates: "2022 – Present" }, { id: "R2", title: "Intern", org: "Beta", dates: "2021 – 2021" }],
    education: [{ text: "BSc Business Analytics, NUS", dates: "2018 – 2022" }],
    facts: [
      { kind: "R1", text: "Built 6 dashboards for 30 store managers", skills: ["Tableau"] },
      { kind: "R1", text: "Wrote SQL to clean 2 years of sales data", skills: ["SQL"] },
      { kind: "R2", text: "Tagged 400 receipts for the finance team" },
      { kind: "P", text: "Built a bus-arrival bot used by 120 classmates" },
    ],
    skills: ["SQL", "Tableau"],
  });
}

async function tailor(jd = JD) {
  await page.goto(srv.url + "/app#/tailor");
  await page.getByRole("textbox", { name: "Job description" }).fill(jd);
  await page.getByRole("button", { name: "Tailor my resume" }).click();
  await page.waitForURL((u) => u.hash.startsWith("#/resume/"), { timeout: 20_000 });
  await visible(page.getByRole("region", { name: "Download" }));
}
const line = (t) => page.locator(".line", { hasText: t });
const exportBar = () => page.getByRole("region", { name: "Download" });

async function pdfText(download) {
  const dir = mkdtempSync(join(tmpdir(), "bbf-"));
  const file = join(dir, "r.pdf");
  await download.saveAs(file);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), useSystemFonts: false, isEvalSupported: false }).promise;
  let out = "";
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    out += c.items.map((i) => i.str + (i.hasEOL ? "\n" : " ")).join("");
  }
  return out.replace(/[ \t]+/g, " ");
}

describe("AT-2.16 / 2.17 / 2.19 / 2.22 / 2.23 / X.4: generate, see sources, fix, report, export", () => {
  it("full journey on a phone", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi({ delayMs: 600, extra: (out) => {
      out.roles[0].bullets.push({ text: "Built 6 dashboards in Python for 30 store managers", kind: "claim", facts: ["F1"] }); // Python unsupported
      return {};
    } });
    await page.goto(srv.url + "/app#/tailor");
    await page.getByRole("textbox", { name: "Job description" }).fill(JD);
    const t0 = Date.now();
    await page.getByRole("button", { name: "Tailor my resume" }).click();
    await visible(page.getByText("Reading the job ad…"), 2000); // AT-2.16 progress state
    await page.waitForURL((u) => u.hash.startsWith("#/resume/"), { timeout: 20_000 });
    await visible(exportBar());
    expect(Date.now() - t0).toBeLessThan(20_000);
    await noSideScroll(); // AT-X.4
    expect(await page.locator("#view").innerText()).not.toMatch(/\bnull\b|\bfalse\b|\bundefined\b/);

    // AT-2.17: one flagged line blocks export
    await visible(line("in Python").getByText("“Python” isn't in the facts this line uses."));
    await visible(exportBar().getByText("1 line needs attention"));
    expect(await exportBar().getByRole("button", { name: "Download PDF" }).isDisabled()).toBe(true);

    // AT-2.19: tap a valid line → Backed by + edit link
    await line("Wrote SQL to clean").getByRole("button").first().click();
    await visible(line("Wrote SQL to clean").getByText("Backed by:"));
    await visible(line("Wrote SQL to clean").locator(".backed").getByText("Wrote SQL to clean 2 years of sales data"));
    expect(await line("Wrote SQL to clean").getByRole("link", { name: "Edit fact" }).getAttribute("href")).toBe("#/bank");

    // AT-2.23: Report this line
    await line("Wrote SQL to clean").getByRole("button", { name: "Report this line" }).click();
    await line("Wrote SQL to clean").getByRole("textbox", { name: "What's wrong with this line?" }).fill("Wrong year");
    await line("Wrote SQL to clean").getByRole("button", { name: "Send report" }).click();
    await expect.poll(() => rows("SELECT type, resume_line_id, fact_ids, message FROM feedback")).toEqual([
      { type: "wrong_content", resume_line_id: expect.any(String), fact_ids: '["F2"]', message: 'Line: "Wrote SQL to clean 2 years of sales data"\n\nWrong year' },
    ]);

    // Fix by override → export enabled, line_override logged
    await line("in Python").getByRole("button").first().click();
    await line("in Python").getByRole("button", { name: "Keep it anyway" }).click();
    await visible(line("in Python").getByText("You chose to keep this line as written."));
    await expect.poll(() => exportBar().getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true);
    await expect.poll(() => rows("SELECT COUNT(*) n FROM events WHERE name = 'line_override'")[0].n).toBe(1);

    // AT-2.22: the PDF has the header, single column text in reading order, nothing SG resumes omit
    const [download] = await Promise.all([page.waitForEvent("download"), exportBar().getByRole("button", { name: "Download PDF" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^Jane_Tan_.*\.pdf$/);
    const txt = await pdfText(download);
    const order = ["Jane Tan", "Singapore · +65 9123 4567", "EXPERIENCE", "Data Analyst, Acme", "Built 6 dashboards for 30 store managers", "Intern, Beta", "Tagged 400 receipts", "PROJECTS", "EDUCATION", "BSc Business Analytics, NUS", "SKILLS"];
    let at = -1;
    for (const s of order) { const i = txt.indexOf(s, at + 1); expect([s, i > at]).toEqual([s, true]); at = i; }
    expect(txt).not.toMatch(/NRIC|date of birth|marital|photo/i);
    expect(rows("SELECT properties FROM events WHERE name = 'resume_exported'").map((r) => JSON.parse(r.properties).format)).toEqual(["pdf"]);

    // Word works too
    const [doc] = await Promise.all([page.waitForEvent("download"), exportBar().getByRole("button", { name: "Download Word" }).click()]);
    expect(doc.suggestedFilename()).toMatch(/\.docx$/);
    await noSideScroll();
  }, 90_000);
});

describe("AT-2.17 fixing by editing, and the editing tools", () => {
  it("edit a flagged line to something true; reorder; add a line; remove a skill", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi({ extra: (out) => { out.roles[0].bullets[0] = { text: "Built 9 dashboards for 30 store managers", kind: "claim", facts: ["F1"] }; out.projects = []; return {}; } });
    await tailor();
    await visible(line("Built 9 dashboards").getByText("The number “9” isn't in the fact this line uses."));
    await line("Built 9 dashboards").getByRole("button").first().click();
    await line("Built 9 dashboards").getByRole("button", { name: "Edit" }).click();
    await page.getByRole("textbox", { name: "Edit line" }).fill("Built 6 dashboards for 30 store managers");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => exportBar().getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true);

    // Reorder: move the SQL line up
    await line("Wrote SQL").getByRole("button").first().click();
    await line("Wrote SQL").getByRole("button", { name: "Move line up" }).click();
    await expect.poll(async () => (await page.locator(".r-role").first().locator(".line-text").allTextContents())[0]).toBe("Wrote SQL to clean 2 years of sales data");

    // Add the project line the AI left out
    await page.getByText("+ Add a line from your facts").last().click();
    await page.getByRole("combobox", { name: "Fact to add" }).last().selectOption({ label: "Built a bus-arrival bot used by 120 classmates" });
    await page.getByRole("button", { name: "Add", exact: true }).last().click();
    await visible(line("bus-arrival bot"));

    // Remove a skill
    await page.getByRole("button", { name: "Remove Tableau" }).click();
    await expect.poll(() => JSON.parse(rows("SELECT skills FROM tailored_resumes")[0].skills)).toEqual([{ group: "Skills", items: ["SQL"] }]);
    await noSideScroll();
  }, 60_000);
});

describe("AT-2.18 stale lines in the browser", () => {
  it("editing a cited fact marks the line stale and blocks export until Re-check", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi();
    await tailor();
    const resumeUrl = page.url();
    await expect.poll(() => exportBar().getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true);
    // Edit F3 in the fact bank (as the user would on My facts)
    expect((await page.evaluate(async () => (await fetch("/api/facts/F3", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Tagged 400 receipts for the finance team in 2 weeks" }) })).status))).toBe(200);
    await page.goto(resumeUrl);
    await page.reload();
    await visible(line("Tagged 400 receipts").getByText("A fact this line uses has changed since it was checked. Press Re-check."));
    expect(await exportBar().getByRole("button", { name: "Download PDF" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Re-check", exact: true }).click();
    await expect.poll(() => exportBar().getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true);
  }, 60_000);
});

describe("AT-2.21 gap finder", () => {
  it("Yes → tagged add-fact form → regenerate → matched; No → known gap, not asked for again", async () => {
    await signIn("jane@example.com");
    await seedJane();
    const parsed = { title: "Data Analyst", company: "Straits Insights", seniority: "junior", must_have_skills: ["SQL", "Google Analytics"], nice_to_have_skills: ["Python"], responsibilities: [], keywords: [] };
    srv.ai.reply = fakeAi({ parsed });
    await tailor();
    const ga = page.locator(".req", { hasText: "Google Analytics" });
    await visible(ga.getByText("Do you have real experience with Google Analytics?"));
    await ga.getByRole("button", { name: "Yes, I have" }).click();
    expect(await ga.getByRole("textbox", { name: "Skills used" }).inputValue()).toBe("Google Analytics");
    await ga.getByRole("textbox", { name: "New fact" }).fill("Set up Google Analytics tracking for the store website");
    await ga.getByRole("button", { name: "Add fact" }).click();
    await expect.poll(() => rows("SELECT source, skills FROM facts WHERE text LIKE 'Set up Google Analytics%'")).toEqual([{ source: "gap_prompt", skills: '["Google Analytics"]' }]);

    const py = page.locator(".req", { hasText: "Python" });
    await py.getByRole("button", { name: "No" }).click();
    await visible(page.locator(".req", { hasText: "Python" }).getByText("Known gap"));

    const before = page.url();
    await page.getByRole("button", { name: "Regenerate with my new facts" }).click();
    await page.waitForURL((u) => u.href !== before && u.hash.startsWith("#/resume/"));
    await visible(page.locator(".req-match", { hasText: "Google Analytics" }));
    await visible(page.locator(".req", { hasText: "Python" }).getByText("Known gap"));
    const last = text(srv.aiCalls.at(-1).input);
    expect(/<requirements>([\s\S]*?)<\/requirements>/.exec(last)[1]).not.toMatch(/Python/);
    expect(rows("SELECT COUNT(*) n FROM tailored_resumes")[0].n).toBe(2);
  }, 60_000);
});

describe("AT-2.24 activation + AT-X.5 keyboard only", () => {
  it("new user: import → confirm → tailor → fix a flag → export, keyboard only, in under 5 minutes", async () => {
    srv.ai.reply = fakeAi({ extra: (out) => { out.summary.push({ text: "Has 10 years of Java experience", kind: "boilerplate", facts: [] }); return {}; } });
    const t0 = Date.now();
    await signIn("newbie@example.com");
    await page.waitForURL((u) => u.hash === "#/onboarding");
    await page.getByLabel("Upload your resume (PDF or Word)").setInputFiles(RESUME_PDF);
    await visible(page.getByText(/Read 2 pages from sg_fresh_grad\.pdf/));
    await page.getByRole("button", { name: "Import", exact: true }).press("Enter");
    await page.waitForURL((u) => u.hash === "#/review");
    const done = page.getByRole("heading", { name: "All reviewed" });
    for (let i = 0; i < 40 && !(await done.isVisible()); i++) {
      const btn = page.getByRole("button", { name: /^Confirm all/ }).first();
      if (await btn.count()) await btn.press("Enter");
      await page.waitForTimeout(200);
    }
    await visible(done);
    await page.goto(srv.url + "/app#/tailor");
    await page.getByRole("textbox", { name: "Job description" }).fill(JD);
    await page.getByRole("button", { name: "Tailor my resume" }).press("Enter");
    await page.waitForURL((u) => u.hash.startsWith("#/resume/"), { timeout: 20_000 });
    // The injected Java line is flagged; fix it with the keyboard: open it, remove it.
    await visible(line("10 years of Java").getByText("This line isn't backed by any of your facts."));
    await line("10 years of Java").getByRole("button").first().press("Enter");
    await line("10 years of Java").getByRole("button", { name: "Remove" }).press("Enter");
    await expect.poll(() => line("10 years of Java").count()).toBe(0);
    const pdf = exportBar().getByRole("button", { name: "Download PDF" });
    await expect.poll(() => pdf.isEnabled()).toBe(true);
    const [download] = await Promise.all([page.waitForEvent("download"), pdf.press("Enter")]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(5 * 60_000);
    console.log(`sign-up to exported resume took ${(elapsed / 1000).toFixed(1)}s`);
  }, 120_000);
});

describe("gap finder: use a fact you already have (owner feedback 2026-11-29)", () => {
  it("suggests likely facts; 'This shows it' tags the fact, the requirement turns matched, lines stay clean", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi({ parsed: { title: "Analyst", company: "", seniority: "junior", must_have_skills: ["SQL", "store analytics", "SEO fundamentals"], nice_to_have_skills: [], responsibilities: [], keywords: [] } });
    await tailor(`${JD}
Also needed: store analytics and SEO fundamentals.`); // the parse check drops skills the ad doesn't mention
    const need = page.locator(".req", { hasText: "store analytics" });
    await need.getByRole("button", { name: "Yes, I have" }).click();
    await visible(need.getByText("Already have a fact that shows store analytics?"));
    await need.getByRole("button", { name: /^This shows store analytics: Built 6 dashboards/ }).click();
    await visible(page.locator(".req-match", { hasText: "store analytics" }));
    expect(JSON.parse(rows("SELECT skills FROM facts WHERE id = 'F1'")[0].skills)).toEqual(["Tableau", "store analytics"]);
    await expect.poll(() => exportBar().getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true); // re-checked, not stale
    await visible(page.locator(".req", { hasText: "SEO fundamentals" }).getByText("Missing")); // no SEO fact
    await noSideScroll();
  }, 60_000);
});
