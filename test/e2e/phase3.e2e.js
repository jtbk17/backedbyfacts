// Phase 3 browser tests: AT-3.1 (download → card), AT-3.2 (drag and status
// menu), AT-3.5 (email answer link, once), AT-3.7 (unsubscribe link and
// setting), AT-3.10 (hand-added job → tailor from its card), AT-X.4 (375 px),
// AT-X.5 (keyboard). Fake AI, fake email sender; nothing leaves the machine.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { seedBank } from "../helpers.js";
import { clearConfigCache } from "../../src/config.js";
import { runOutcomePrompts } from "../../src/outcomes.js";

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
  page = await (await browser.newContext({ viewport: { width: WIDTH, height: 900 }, acceptDownloads: true })).newPage();
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => { throw e; });
});
afterEach(async () => { await page?.context().close(); await srv?.close(); });

const rows = (sql, ...a) => srv.env.DB.raw.prepare(sql).all(...a);
const visible = (locator, timeout = 10_000) => expect.poll(() => locator.isVisible(), { timeout }).toBe(true);
const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
const text = (input) => (input.messages || []).map((m) => m.content).join("\n");

function fakeAi() {
  return async (model, input) => {
    if (/You read a job posting/.test(text(input))) return { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] };
    const facts = [...text(input).matchAll(/^(F\d+) \[(R\d+)[^\]]*\]: (.*)$/gm)];
    return { summary: [], roles: [{ role: "R1", bullets: facts.map((m) => ({ text: m[3], kind: "claim", facts: [m[1]] })) }], projects: [], certifications: [], skills: [], coverage: [] };
  };
}
async function signIn(email) {
  await page.goto(srv.url + "/app#/signin");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
  await form.locator("input").fill(email);
  await form.getByRole("button", { name: "Dev sign in" }).click();
  await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
}
async function seedJane() {
  await seedBank(srv.env.DB, "jane@example.com", { profile: { name: "Jane Tan" },
    roles: [{ id: "R1", title: "Analyst", org: "Acme", dates: "2022 – Present" }], facts: [{ kind: "R1", text: "Wrote SQL to clean 2 years of sales data", skills: ["SQL"] }], skills: ["SQL"] });
}
const card = (t) => page.locator(".app-card", { hasText: t });
const column = (name) => page.getByRole("region", { name: new RegExp(`^${name} \\(\\d+\\)$`) });

describe("AT-3.1 / 3.2 tracker from a download; status menu and drag", () => {
  it("download puts the job on the board; status menu moves it; drag works on desktop", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi();
    await page.goto(srv.url + "/app#/tailor");
    await page.getByRole("textbox", { name: "Job description" }).fill("Data Analyst at Kopi Co. SQL needed.");
    await page.getByRole("button", { name: "Tailor my resume" }).click();
    await page.waitForURL((u) => u.hash.startsWith("#/resume/"));
    const pdf = page.getByRole("region", { name: "Download" }).getByRole("button", { name: "Download PDF" });
    await expect.poll(() => pdf.isEnabled()).toBe(true);
    await Promise.all([page.waitForEvent("download"), pdf.click()]);
    await Promise.all([page.waitForEvent("download"), pdf.click()]); // second download: still one card

    await page.getByRole("link", { name: "Tracker" }).click();
    await visible(column("Saved").getByText("Data Analyst"));
    expect(await page.locator(".app-card").count()).toBe(1);
    await visible(card("Data Analyst").getByRole("link", { name: "Resume" }));
    await noSideScroll(); // AT-X.4
    expect(await page.locator("#view").innerText()).not.toMatch(/\bnull\b|\bfalse\b|\bundefined\b/);

    // Keyboard / phone: status menu (AT-X.5)
    const menu = card("Data Analyst").getByRole("combobox", { name: /Status for Data Analyst/ });
    await menu.focus();
    await menu.selectOption("applied");
    await visible(column("Applied").getByText("Data Analyst"));
    await expect.poll(() => rows("SELECT status, applied_at FROM applications")[0].applied_at).toBeTruthy();
    expect(rows("SELECT properties FROM events WHERE name = 'status_changed'").map((r) => JSON.parse(r.properties))).toEqual([{ old: "saved", new: "applied" }]);

    // Desktop drag and drop
    await page.setViewportSize({ width: 1300, height: 900 });
    await card("Data Analyst").locator(".app-head").dragTo(column("Interviewing").locator(".col-head"));
    await visible(column("Interviewing").getByText("Data Analyst"));
    expect(rows("SELECT status FROM applications")[0].status).toBe("interviewing");
  }, 90_000);
});

describe("AT-3.10 hand-added job with a job ad → tailor from its card", () => {
  it("one card throughout; the Tailor page opens pre-filled", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi();
    await page.goto(srv.url + "/app#/tracker");
    await page.getByRole("button", { name: "+ Add a job" }).click();
    await page.getByRole("textbox", { name: "Job title" }).fill("Data Analyst");
    await page.getByRole("textbox", { name: "Company" }).fill("Kopi Co");
    await page.getByRole("textbox", { name: "Job ad (optional)" }).fill("Data Analyst at Kopi Co. SQL needed.");
    await page.getByRole("button", { name: "Add job" }).click();
    await card("Data Analyst").getByRole("link", { name: "Tailor a resume for this job" }).click();
    await visible(page.getByText(/Tailoring for the job on your tracker: Data Analyst at Kopi Co/));
    expect(await page.getByRole("textbox", { name: "Job description" }).inputValue()).toBe("Data Analyst at Kopi Co. SQL needed.");
    await page.getByRole("button", { name: "Tailor my resume" }).click();
    await page.waitForURL((u) => u.hash.startsWith("#/resume/"));
    const pdf = page.getByRole("region", { name: "Download" }).getByRole("button", { name: "Download PDF" });
    await expect.poll(() => pdf.isEnabled()).toBe(true);
    await Promise.all([page.waitForEvent("download"), pdf.click()]);
    await page.goto(srv.url + "/app#/tracker");
    await visible(card("Data Analyst").getByRole("link", { name: "Resume" }));
    expect(await page.locator(".app-card").count()).toBe(1);
  }, 90_000);
});

describe("emailed links opened in a fresh, signed-out tab (regression)", () => {
  it("an email sign-in link signs you in; it isn't bounced to the sign-in screen", async () => {
    const r = await page.request.post(srv.url + "/api/auth/email", { headers: { origin: srv.url }, data: { email: "fresh@example.com" } });
    const { devLink } = await r.json();
    expect(devLink).toMatch(/\/app#\/email-login\?token=/);
    const fresh = await page.context().browser().newPage();
    await fresh.goto(devLink);
    await fresh.waitForURL((u) => u.hash && !u.hash.startsWith("#/email-login") && !u.hash.startsWith("#/signin"), { timeout: 15_000 });
    expect(rows("SELECT COUNT(*) n FROM users WHERE email = 'fresh@example.com'")[0].n).toBe(1);
    await fresh.close();
  }, 60_000);
});

describe("AT-3.5 / 3.7 email links", () => {
  async function emailLinks() {
    Object.assign(srv.env, { RESEND_API_KEY: "re_test", MAIL_FROM: "Backed by Facts <noreply@backedbyfacts.com>", SITE_ORIGIN: srv.url });
    const sent = [];
    await runOutcomePrompts(srv.env, Date.now(), async (u, init) => { sent.push(JSON.parse(init.body)); return new Response("{}"); });
    const t = sent.at(-1).text;
    return { interview: /(http\S+#\/outcome\?t=[0-9a-f]+&a=interview)/.exec(t)[1], unsubscribe: /(http\S+#\/unsubscribe\?t=[0-9a-f]+)/.exec(t)[1], count: sent.length };
  }
  async function appliedTwoWeeksAgo() {
    await page.goto(srv.url + "/app#/tracker");
    await page.getByRole("button", { name: "+ Add a job" }).click();
    await page.getByRole("textbox", { name: "Job title" }).fill("Analyst");
    await page.getByRole("textbox", { name: "Company" }).fill("Beta");
    await page.getByRole("combobox", { name: "Status" }).selectOption("applied");
    await page.getByRole("button", { name: "Add job" }).click();
    await visible(card("Analyst"));
    srv.env.DB.raw.prepare("UPDATE applications SET applied_at = ?").run(new Date(Date.now() - 15 * 864e5).toISOString());
  }

  it("AT-3.5 the Interview link answers once (even signed out); the second time it has expired", async () => {
    await signIn("jane@example.com");
    await appliedTwoWeeksAgo();
    const links = await emailLinks();
    // The email is opened in a brand-new, signed-out browser tab.
    const fresh = await (await browser.newContext({ viewport: { width: WIDTH, height: 900 } })).newPage();
    await fresh.goto(links.interview);
    await expect.poll(() => fresh.getByRole("heading", { name: "Thanks, noted" }).isVisible(), { timeout: 10_000 }).toBe(true);
    expect(await fresh.getByText(`We've marked Analyst at Beta as "Interview" on your tracker.`).isVisible()).toBe(true);
    expect(fresh.url()).not.toMatch(/t=/); // token removed from the address bar
    await fresh.context().close();
    expect(rows("SELECT status, outcome FROM applications")[0]).toEqual({ status: "interviewing", outcome: "interview" });
    // The same link a second time (any browser): expired, nothing changes.
    await page.goto(links.interview);
    await page.reload();
    await visible(page.getByRole("heading", { name: "This link has expired" }));
    expect(rows("SELECT COUNT(*) n FROM events WHERE name = 'outcome_reported'")[0].n).toBe(1);
  }, 60_000);

  it("AT-3.7 unsubscribe link, and the Account setting, stop the emails", async () => {
    await signIn("jane@example.com");
    await appliedTwoWeeksAgo();
    const links = await emailLinks();
    await page.goto(links.unsubscribe);
    await visible(page.getByRole("heading", { name: "You're unsubscribed" }));
    expect(rows("SELECT email_reminders FROM users")[0].email_reminders).toBe(0);
    await page.goto(srv.url + "/app#/account");
    const box = page.getByRole("checkbox", { name: "Email me about my applications" });
    await expect.poll(() => box.isChecked()).toBe(false);
    await box.check();
    await expect.poll(() => rows("SELECT email_reminders FROM users")[0].email_reminders).toBe(1);
    await box.uncheck();
    await expect.poll(() => rows("SELECT email_reminders FROM users")[0].email_reminders).toBe(0);
    // In-app prompt still shows
    await page.goto(srv.url + "/app#/tracker");
    await visible(page.getByText("Did you hear back from Beta?"));
    await page.getByRole("button", { name: "No response yet" }).click();
    await expect.poll(() => rows("SELECT outcome FROM applications")[0].outcome).toBe("no_response");
    await noSideScroll();
  }, 60_000);
});
