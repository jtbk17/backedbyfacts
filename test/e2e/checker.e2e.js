// Free ATS resume checker in a real browser: AT-C.2 (real PDFs), AT-C.4, AT-C.5.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { readFileSync, readdirSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { startServer } from "./server.mjs";

let browser, srv, context, page, requests;
const WIDTH = 360;

beforeAll(async () => {
  for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
  if (!browser) throw new Error("No installed Chrome or Edge found for the e2e tests.");
}, 180_000); // starting Chrome can be slow on a busy machine
afterAll(async () => { await browser?.close(); });
beforeEach(async () => {
  srv = await startServer();
  context = await browser.newContext({ viewport: { width: WIDTH, height: 900 } });
  await context.addCookies([{ name: "bbf_consent", value: "denied", url: srv.url }]); // no banner in the way
  await context.route(/google(tagmanager|-analytics)\.com/, (r) => r.abort());
  page = await context.newPage();
  page.on("pageerror", (e) => { throw e; });
  requests = [];
  page.on("request", (r) => requests.push({ url: r.url(), method: r.method(), body: r.postData() || "" }));
  await page.goto(srv.url + "/ats-resume-checker");
  await page.getByRole("button", { name: "Check my resume" }).waitFor();
});
afterEach(async () => { await context?.close(); await srv?.close(); });

const upload = (name, buffer, mimeType) => page.locator("#ats-file").setInputFiles({ name, mimeType, buffer: Buffer.from(buffer) });
const ready = (name) => expect.poll(() => page.getByText(`${name} is ready`).isVisible(), { timeout: 15_000 }).toBe(true);
const results = () => page.locator(".checker-results");

describe("ATS checker in the browser", () => {
  it("each template PDF and Word file is read and checked; PDFs read as single column; nothing is sent anywhere", async () => {
    const dir = new URL("../../public/downloads/", import.meta.url);
    const files = readdirSync(dir).filter((f) => /\.(pdf|docx)$/.test(f));
    expect(files.length).toBe(10);
    for (const f of files) {
      requests.length = 0;
      await upload(f, readFileSync(new URL(f, dir)), f.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      await ready(f);
      await page.getByRole("button", { name: "Check my resume" }).click();
      await expect.poll(() => results().getByText(/checks passed\./).isVisible()).toBe(true);
      if (f.endsWith(".pdf")) expect(await results().getByText("Single-column layout").isVisible(), f).toBe(true);
      // Privacy: no request sends data, and none goes anywhere but our own site.
      expect(requests.filter((r) => r.method !== "GET"), f).toEqual([]);
      expect(requests.filter((r) => !r.url.startsWith(srv.url)), f).toEqual([]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  }, 120_000);

  it("a real two-column PDF fails the layout check", async () => {
    const doc = await PDFDocument.create();
    const pg = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 14; i++) {
      pg.drawText(`Sidebar skills and tools line ${i}`, { x: 40, y: 780 - i * 22, size: 10, font });
      pg.drawText(`Built monthly sales dashboards for managers ${i}`, { x: 260, y: 780 - i * 22, size: 10, font });
    }
    await upload("two-column.pdf", await doc.save(), "application/pdf");
    await ready("two-column.pdf");
    await page.getByRole("button", { name: "Check my resume" }).click();
    await expect.poll(() => results().getByText("Two-column layout").isVisible()).toBe(true);
  }, 60_000);

  it("a PDF with no text (a scan) gets a clear message", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    await upload("scan.pdf", await doc.save(), "application/pdf");
    await expect.poll(() => results().getByRole("alert").textContent(), { timeout: 15_000 }).toMatch(/no readable text/);
  }, 60_000);

  it("pasted text plus a job ad shows the job match, alias-aware, with the honest limits", async () => {
    await page.locator("#ats-text").fill("Jane Lim\njane@example.com · 9123 4567\n\nExperience\nData Analyst, Lion City Retail   Jan 2022 – Present\n• Built dashboards in Microsoft Excel and Tableau\n\nEducation\nBSc, NUS, 2021\n\nSkills\nExcel, Tableau, SQL");
    await page.locator("#ats-ad").fill("We need MS Excel and SQL. Power BI is a plus.");
    await page.getByRole("button", { name: "Check my resume" }).click();
    const match = page.locator(".checker-match");
    await expect.poll(() => match.isVisible()).toBe(true);
    expect(await match.textContent()).toMatch(/mentions 3 tools or skills we recognise\. Your resume shows 2\./);
    expect(await match.locator(".chip-ok").allTextContents()).toEqual(["MS Excel", "SQL"]);
    expect(await match.locator(".chip-miss").allTextContents()).toEqual(["Power BI"]);
    expect(await match.textContent()).toMatch(/Only add a skill if you really have it/);
    // GA4: one ats_check_completed with a bucket, never any text.
    const ev = await page.evaluate(() => (window.dataLayer || []).filter((x) => x && x[0] === "event").map((x) => [x[1], x[2]]));
    expect(ev.filter((x) => x[0] === "ats_check_completed")).toEqual([["ats_check_completed", { score_bucket: expect.stringMatching(/^(0-39|40-69|70-100)$/), mode: "paste", job_ad: true }]]);
    expect(JSON.stringify(ev)).not.toMatch(/Jane|Excel|Lion City/);
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    expect(await page.getByRole("link", { name: "Build it free →" }).getAttribute("href")).toBe("/app");
  }, 60_000);

  it("nothing to check → a prompt, not an error", async () => {
    await page.getByRole("button", { name: "Check my resume" }).click();
    expect(await results().getByRole("alert").textContent()).toMatch(/Upload your resume or paste its text first/);
  });
});
