// Phase 1 browser tests: AT-1.5 review actions, AT-1.8 nudge, AT-1.11 activation
// timing, AT-X.4 phone width. Fake AI (recorded fixture output); real Worker.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { seedBank } from "../helpers.js";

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
  srv = await startServer();
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 800 } });
  page = await context.newPage();
  page.on("dialog", (d) => d.accept()); // "Delete this fact?"
  page.on("pageerror", (e) => { throw e; });
});
afterEach(async () => { await page?.context().close(); await srv?.close(); });

const rows = (sql, ...args) => srv.env.DB.raw.prepare(sql).all(...args);
const visible = (locator) => expect.poll(() => locator.isVisible(), { timeout: 10_000 }).toBe(true);
const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);

async function signIn(email) {
  await page.goto(srv.url + "/app#/signin");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
  await form.locator("input").fill(email);
  await form.getByRole("button", { name: "Dev sign in" }).click();
  await page.waitForURL((u) => !u.hash.startsWith("#/signin")); // not waitForFunction: CSP blocks its eval
}
const pending = (kind, text, extra = {}) => ({ kind, text, confidence: "needs_review", source: "resume_import", ...extra });
async function seedReview() {
  await seedBank(srv.env.DB, "jane@example.com", {
    profile: { name: "Jane" },
    roles: [{ id: "R1", title: "Data Analyst", org: "Acme", dates: "2022 – Present" }, { id: "R2", title: "Intern", org: "Beta", dates: "2021" }],
    facts: [
      pending("R1", "Built dashboards for 30 managers"),       // F1  confirm one
      pending("R1", "Automated the weekly report"),            // F2  merge with F3
      pending("R1", "Sent it to the finance team"),            // F3
      pending("R1", "Wrote SQL and ran the monthly close"),    // F4  split
      pending("R1", "Typo fakt about 5 reports"),              // F5  edit
      pending("R1", "Duplicate line"),                         // F6  delete
      pending("R2", "Cleaned 2 years of sales data"),          // F7  Confirm all (R2)
      pending("R2", "Presented to 3 directors"),               // F8
      pending("R2", "Tagged 400 receipts"),                    // F9
      pending("P", "Built a bus-arrival bot"),                 // F10 stays pending
      pending("P", "Kaggle notebook with 200 upvotes"),        // F11 stays pending
      pending("G", "Speaks Mandarin"),                         // F12 stays pending
    ],
  });
}
const group = (name) => page.getByRole("region", { name });
const item = (text) => page.locator(".review-item", { hasText: text });

describe("AT-1.11 activation: sign-in → import a 2-page PDF → confirm all, in under 2 minutes", () => {
  it("a new user gets a reviewed fact bank fast (fake AI)", async () => {
    srv.ai.reply = () => RECORDED;
    const t0 = Date.now();
    await signIn("newbie@example.com");
    await page.waitForURL((u) => u.hash === "#/onboarding"); // new users land on Import
    await page.getByLabel("Upload your resume (PDF or Word)").setInputFiles(RESUME_PDF);
    await visible(page.getByText(/Read 2 pages from sg_fresh_grad\.pdf/));
    expect(await page.getByRole("textbox", { name: "Resume text" }).inputValue()).toContain("Merlion Logistics Pte Ltd");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.waitForURL((u) => u.hash === "#/review");
    await visible(page.getByText(/facts? added for review/));

    // Confirm every group with its "Confirm all" button.
    const done = page.getByRole("heading", { name: "All reviewed" });
    for (let i = 0; i < 40 && !(await done.isVisible()); i++) {
      const btn = page.getByRole("button", { name: /^Confirm all/ }).first();
      if (await btn.count()) await btn.click();
      await page.waitForTimeout(200);
    }
    await visible(done);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(120_000);

    const facts = rows("SELECT confidence, source FROM facts WHERE deleted_at IS NULL");
    expect(facts.length).toBeGreaterThanOrEqual(10);
    expect(facts.every((f) => f.confidence === "confirmed" && f.source === "resume_import")).toBe(true);
    expect(rows("SELECT org FROM roles ORDER BY seq").map((r) => r.org)).toEqual(["Merlion Logistics Pte Ltd", "Kopi Analytics Pte Ltd", "NUS Business School"]);
    console.log(`activation took ${(elapsed / 1000).toFixed(1)}s`);
  }, 130_000);
});

describe("AT-1.5 review screen", () => {
  it("groups by job; confirm, edit, merge, split and delete each work; 'Confirm all' touches one group only", async () => {
    await signIn("jane@example.com");
    await seedReview();
    await page.goto(srv.url + "/app#/review");
    await visible(page.getByRole("heading", { name: "Review your facts" }));
    for (const name of ["Data Analyst, Acme", "Intern, Beta", "Projects", "Other background"]) await visible(group(name));
    expect(await page.locator("#view").innerText()).not.toMatch(/\bnull\b|\bfalse\b|\bundefined\b/); // stray empty values never show as text
    await noSideScroll(); // AT-X.4

    // Confirm one
    await item("Built dashboards for 30 managers").getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(() => rows("SELECT confidence FROM facts WHERE id = 'F1'")[0].confidence).toBe("confirmed");

    // Edit
    await item("Typo fakt").getByRole("button", { name: "Edit" }).click();
    await page.getByRole("textbox", { name: "Edit fact" }).fill("Fixed fact about 5 reports");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => rows("SELECT text, version FROM facts WHERE id = 'F5'")[0]).toEqual({ text: "Fixed fact about 5 reports", version: 2 });

    // Merge two in the same group
    await item("Automated the weekly report").getByRole("checkbox").check();
    await item("Sent it to the finance team").getByRole("checkbox").check();
    await group("Data Analyst, Acme").getByRole("button", { name: "Merge 2 selected" }).click();
    await page.getByRole("textbox", { name: "Merged fact" }).fill("Automated the weekly report and sent it to the finance team");
    await page.getByRole("button", { name: "Save merged fact" }).click();
    await expect.poll(() => rows("SELECT id FROM facts WHERE id IN ('F2','F3') AND deleted_at IS NOT NULL").length).toBe(2);
    expect(rows("SELECT kind, confidence FROM facts WHERE text = 'Automated the weekly report and sent it to the finance team'")).toEqual([{ kind: "R1", confidence: "confirmed" }]);

    // Split
    await item("Wrote SQL and ran the monthly close").getByRole("button", { name: "Split" }).click();
    await page.getByRole("textbox", { name: "Part 1" }).fill("Wrote SQL for reports");
    await page.getByRole("textbox", { name: "Part 2" }).fill("Ran the monthly close");
    await page.getByRole("button", { name: "Save parts" }).click();
    await expect.poll(() => rows("SELECT text FROM facts WHERE kind = 'R1' AND confidence = 'confirmed' AND deleted_at IS NULL AND text IN ('Wrote SQL for reports','Ran the monthly close')").length).toBe(2);

    // Delete
    await item("Duplicate line").getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => rows("SELECT deleted_at FROM facts WHERE id = 'F6'")[0].deleted_at).toBeTruthy();

    // Confirm all on "Intern, Beta" only
    await group("Intern, Beta").getByRole("button", { name: "Confirm all (3)" }).click();
    await expect.poll(() => rows("SELECT COUNT(*) AS n FROM facts WHERE kind = 'R2' AND confidence = 'confirmed'")[0].n).toBe(3);
    expect(rows("SELECT id FROM facts WHERE kind IN ('P','G') AND confidence = 'needs_review' ORDER BY seq").map((r) => r.id)).toEqual(["F10", "F11", "F12"]);
    await expect.poll(() => group("Intern, Beta").count()).toBe(0); // group gone from review
    await visible(group("Projects"));
    await noSideScroll();
  }, 60_000);
});

describe("AT-1.8 'Add a number' nudge", () => {
  it("entering 35 and % saves the metric and logs the event; dismissing adds nothing", async () => {
    await signIn("jane@example.com");
    await seedBank(srv.env.DB, "jane@example.com", {
      profile: { name: "Jane" }, roles: [{ id: "R1", title: "Marketer", org: "Acme", dates: "2022" }],
      facts: [{ kind: "R1", text: "Improved website traffic" }, { kind: "R1", text: "Helped the sales team" }, { kind: "R1", text: "Grew signups by 20%" }],
    });
    await page.goto(srv.url + "/app#/bank");
    const fact = (t) => page.locator(".fact", { hasText: t });
    await visible(fact("Improved website traffic").getByRole("group", { name: "Add a number" }));
    expect(await fact("Grew signups by 20%").getByRole("group", { name: "Add a number" }).count()).toBe(0); // AT-1.7 in the UI

    const nudge = fact("Improved website traffic").getByRole("group", { name: "Add a number" });
    await nudge.getByRole("textbox", { name: "Number" }).fill("35");
    await nudge.getByRole("textbox", { name: "Unit" }).fill("%");
    await nudge.getByRole("button", { name: "Add number" }).click();
    await expect.poll(() => JSON.parse(rows("SELECT metrics FROM facts WHERE id = 'F1'")[0].metrics)).toEqual([{ value: "35", unit: "%", label: "" }]);
    await expect.poll(() => rows("SELECT COUNT(*) AS n FROM events WHERE name = 'metric_added_via_nudge'")[0].n).toBe(1);
    await visible(fact("Improved website traffic").getByText("35%"));
    expect(await fact("Improved website traffic").getByRole("group", { name: "Add a number" }).count()).toBe(0);

    await fact("Helped the sales team").getByRole("button", { name: "Not now" }).click();
    await expect.poll(() => rows("SELECT metrics, nudge_dismissed FROM facts WHERE id = 'F2'")[0]).toEqual({ metrics: "[]", nudge_dismissed: 1 });
    await expect.poll(() => fact("Helped the sales team").getByRole("group", { name: "Add a number" }).count()).toBe(0);

    // The strength meter counts the new metric.
    await visible(page.getByText("3 facts · 67% quantified"));
    await noSideScroll();
  }, 60_000);
});
