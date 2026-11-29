// Phase 0 browser tests (plan AT-0.5, AT-0.9), driven through the real UI in
// headless Chrome (or Edge) with playwright-core. Run: npm run test:e2e
// The server is the real Worker with fake AI; see ./server.mjs.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";

const PAUSED = "AI features are paused for maintenance. Your facts are safe — please try again later.";
let browser, srv, page;

async function launch() {
  for (const channel of ["chrome", "msedge"]) {
    try { return await chromium.launch({ channel, headless: true, timeout: 30_000 }); } catch { /* try the next browser */ }
  }
  throw new Error("No installed Chrome or Edge found for the e2e tests.");
}

beforeAll(async () => { browser = await launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });
beforeEach(async () => {
  srv = await startServer();
  const context = await browser.newContext({ viewport: { width: 360, height: 780 } }); // phone width
  page = await context.newPage();
  page.on("dialog", (d) => d.accept()); // confirm() on the kill switch
  page.on("pageerror", (e) => { throw e; });
});
afterEach(async () => { await page?.context().close(); await srv?.close(); });

const rows = (sql, ...args) => srv.env.DB.raw.prepare(sql).all(...args);
/** Poll until fn() is truthy (DB writes after the response are async). */
async function eventually(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function signIn(email) {
  await page.goto(srv.url + "/app#/signin");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
  await form.locator("input").fill(email);
  await form.getByRole("button", { name: "Dev sign in" }).click();
  // Not waitForFunction: its polling uses eval, which the app's CSP (rightly) blocks.
  await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
}

async function askForQuestions(note) {
  await page.goto(srv.url + "/app#/interview");
  await page.getByRole("textbox", { name: "Rough note" }).fill(note);
  await page.getByRole("button", { name: "Next" }).click();
}

describe("AT-0.5 kill switch, through the UI", () => {
  it("admin pauses AI → users see the maintenance message, no AI call, non-AI pages work; resume restores it", async () => {
    await signIn("boss@example.com");

    // Admin presses the kill switch.
    await page.goto(srv.url + "/app#/admin");
    await page.getByRole("button", { name: "Pause AI (kill switch)" }).click();
    await expect.poll(() => page.getByRole("button", { name: "Resume AI" }).isVisible()).toBe(true);
    await expect.poll(() => page.getByText("AI features are paused. Users see a maintenance message").isVisible()).toBe(true);

    // An AI feature now shows the maintenance message and makes no AI call.
    await askForQuestions("made the monthly report faster");
    await expect.poll(() => page.getByText(PAUSED).isVisible()).toBe(true);
    expect(srv.aiCalls).toHaveLength(0);
    expect(await page.getByText("What changed before and after?").count()).toBe(0);

    // Non-AI features keep working.
    await page.goto(srv.url + "/app#/bank");
    await expect.poll(() => page.locator("h1").first().textContent()).toBeTruthy();
    expect(await page.getByText(PAUSED).count()).toBe(0);

    // Resume → the same action works with no other step.
    await page.goto(srv.url + "/app#/admin");
    await page.getByRole("button", { name: "Resume AI" }).click();
    await expect.poll(() => page.getByRole("button", { name: "Pause AI (kill switch)" }).isVisible()).toBe(true);
    await askForQuestions("made the monthly report faster");
    await expect.poll(() => page.getByText("What changed before and after?").isVisible()).toBe(true);
    expect(srv.aiCalls).toHaveLength(1);

    const changes = rows("SELECT properties FROM events WHERE name = 'admin_config_changed' ORDER BY id").map((r) => JSON.parse(r.properties));
    expect(changes.map((c) => [c.key, c.new])).toEqual([["generation_enabled", false], ["generation_enabled", true]]);
  }, 30_000);
});

describe("AT-0.9 feedback button, through the UI", () => {
  async function sendFeedback(type, message, { honeypot } = {}) {
    await page.getByRole("button", { name: "Feedback" }).click();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await dialog.getByRole("combobox", { name: "Feedback type" }).selectOption(type);
    await dialog.getByRole("textbox", { name: "Your message" }).fill(message);
    if (honeypot) await dialog.locator('input[name="website"]').evaluate((el, v) => { el.value = v; }, honeypot);
    await dialog.getByRole("button", { name: "Send feedback" }).click();
    await expect.poll(() => page.getByText("Thanks — your feedback was sent.").isVisible()).toBe(true);
    await expect.poll(() => dialog.isVisible()).toBe(false);
  }

  it("signed out: saved with no user, the page path, the browser's user agent, status new", async () => {
    await page.goto(srv.url + "/app#/signin");
    await sendFeedback("bug", "The sign-in button is hard to find");
    const [row] = await eventually(() => { const r = rows("SELECT * FROM feedback"); return r.length && r; });
    expect(row).toMatchObject({ type: "bug", message: "The sign-in button is hard to find", page_url: "/app#/signin", status: "new", user_id: null });
    expect(row.user_agent).toMatch(/Chrome|Edg/);
  }, 30_000);

  it("signed in: saved against the user; the page URL never keeps query strings", async () => {
    await signIn("jane@example.com");
    await page.goto(srv.url + "/app#/bank?token=secret123");
    await sendFeedback("feature_request", "Let me reorder my roles");
    const [row] = await eventually(() => { const r = rows("SELECT f.*, u.email FROM feedback f JOIN users u ON u.id = f.user_id"); return r.length && r; });
    expect(row).toMatchObject({ type: "feature_request", email: "jane@example.com", page_url: "/app#/bank" });
    expect(JSON.stringify(rows("SELECT * FROM feedback"))).not.toContain("secret123");
  }, 30_000);

  it("a filled honeypot looks like success to the bot but stores nothing", async () => {
    await page.goto(srv.url + "/app#/signin");
    await sendFeedback("other", "buy cheap pills", { honeypot: "http://spam.example" });
    await new Promise((r) => setTimeout(r, 300));
    expect(rows("SELECT * FROM feedback")).toHaveLength(0);
  }, 30_000);

  it("the Feedback button is on every page and fits a 360px screen", async () => {
    await signIn("jane@example.com");
    for (const route of ["#/bank", "#/interview", "#/tailor", "#/account"]) {
      await page.goto(`${srv.url}/${route}`);
      const box = await page.getByRole("button", { name: "Feedback" }).boundingBox();
      expect(box, route).not.toBeNull();
      expect(box.x + box.width, route).toBeLessThanOrEqual(360);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }, 30_000);
});
