// Phase 4 browser tests: AT-4.5 (flagged lines block download and copy; export
// links the tracker card), the resume page and tracker card entry points, the
// greeting, 375 px. Fake AI; nothing leaves the machine.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { seedBank } from "../helpers.js";
import { clearConfigCache } from "../../src/config.js";

const WIDTH = 375;
let browser, srv, context, page;

beforeAll(async () => {
  for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true, timeout: 30_000 }); break; } catch { /* next */ } }
  if (!browser) throw new Error("No installed Chrome or Edge found for the e2e tests.");
}, 180_000);
afterAll(async () => { await browser?.close(); });
beforeEach(async () => {
  clearConfigCache();
  srv = await startServer();
  srv.env.TAILOR_DAILY_LIMIT = "30";
  context = await browser.newContext({ viewport: { width: WIDTH, height: 900 }, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: srv.url });
  page = await context.newPage();
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => { throw e; });
});
afterEach(async () => { await context?.close(); await srv?.close(); });

const text = (input) => (input.messages || []).map((m) => m.content).join("\n");
const visible = (locator, timeout = 10_000) => expect.poll(() => locator.isVisible(), { timeout }).toBe(true);
const JOB = "Data Analyst at Kopi Co. Send applications to Ms Mei Lin Tan. SQL needed.";

/** Job parse, resume, and a cover letter with one sentence that claims an unbacked skill. */
function fakeAi() {
  return async (model, input) => {
    const t = text(input);
    if (/You read a job posting/.test(t)) return { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] };
    if (/You write a cover letter/.test(t)) {
      return {
        contact_name: "Ms Mei Lin Tan",
        paragraphs: [
          { lines: [{ text: "I'm applying for the Data Analyst role at Kopi Co.", kind: "boilerplate", facts: [] }] },
          { lines: [
            { text: "At Acme, I wrote SQL to clean 2 years of sales data.", kind: "claim", facts: ["F1"] },
            { text: "I also have strong Python skills.", kind: "boilerplate", facts: [] },
          ] },
          { lines: [{ text: "I'd welcome the chance to talk.", kind: "boilerplate", facts: [] }] },
        ],
      };
    }
    const facts = [...t.matchAll(/^(F\d+) \[(R\d+)[^\]]*\]: (.*)$/gm)];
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
  await seedBank(srv.env.DB, "jane@example.com", { profile: { name: "Jane Tan", email: "jane@example.com" },
    roles: [{ id: "R1", title: "Analyst", org: "Acme", dates: "2022 – Present" }], facts: [{ kind: "R1", text: "Wrote SQL to clean 2 years of sales data", skills: ["SQL"] }], skills: ["SQL"] });
}
async function tailor() {
  await page.goto(srv.url + "/app#/tailor");
  await page.getByRole("textbox", { name: "Job description" }).fill(JOB);
  await page.getByRole("button", { name: "Tailor my resume" }).click();
  await page.waitForURL((u) => u.hash.startsWith("#/resume/"));
}

describe("Phase 4 cover letters in the browser", () => {
  it("AT-4.5 resume page → write letter; a flagged sentence blocks download and copy; fixing it allows both and links the tracker card", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi();
    await tailor();
    await page.getByRole("link", { name: "Write a cover letter" }).click();
    await page.waitForURL((u) => u.hash.startsWith("#/cover-letter/new"));
    await visible(page.getByText("For Data Analyst at Kopi Co."));
    await page.getByRole("radio", { name: "Warm" }).click();
    await page.getByRole("radio", { name: /Short/ }).click();
    await page.getByRole("button", { name: "Write my cover letter" }).click();
    await page.waitForURL((u) => /^#\/cover-letter\/[0-9a-f-]{36}$/.test(u.hash));

    const letter = page.getByRole("article", { name: "Cover letter" });
    await visible(letter.getByText("Dear Ms Mei Lin Tan,"));
    expect(await letter.getByText("Best regards,").isVisible()).toBe(true);
    await visible(page.getByText("1 sentence needs attention.", { exact: false }));
    const bar = page.getByRole("region", { name: "Download" });
    for (const name of ["Download PDF", "Download Word", "Copy text"]) expect(await bar.getByRole("button", { name }).isDisabled()).toBe(true);
    // Not on the tracker yet.
    expect(srv.env.DB.raw.prepare("SELECT cover_letter_id FROM applications").all().every((a) => !a.cover_letter_id)).toBe(true);

    // Remove the unbacked Python sentence.
    await letter.getByRole("button", { name: /I also have strong Python skills/ }).click();
    await letter.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => bar.getByRole("button", { name: "Download PDF" }).isEnabled()).toBe(true);

    const [pdf] = await Promise.all([page.waitForEvent("download"), bar.getByRole("button", { name: "Download PDF" }).click()]);
    expect(pdf.suggestedFilename()).toMatch(/^Cover_letter_Kopi_Co_Jane_Tan\.pdf$/);
    const [docx] = await Promise.all([page.waitForEvent("download"), bar.getByRole("button", { name: "Download Word" }).click()]);
    expect(docx.suggestedFilename()).toMatch(/\.docx$/);
    await bar.getByRole("button", { name: "Copy text" }).click();
    // Windows keeps clipboard line breaks as \r\n.
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()).then((t) => t.replace(/\r\n/g, "\n"))).toMatch(/^Jane Tan[\s\S]*Dear Ms Mei Lin Tan,[\s\S]*I'm applying for the Data Analyst role at Kopi Co\.[\s\S]*Best regards,\nJane Tan$/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).not.toMatch(/Python/);

    // The tracker card now links the cover letter.
    await page.goto(srv.url + "/app#/tracker");
    const cardEl = page.locator(".app-card", { hasText: "Data Analyst" });
    await visible(cardEl.getByRole("link", { name: "Cover letter ✓" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  }, 120_000);

  it("a tracker card with a job ad offers a cover letter; greeting can be edited; a bad greeting is refused", async () => {
    await signIn("jane@example.com");
    await seedJane();
    srv.ai.reply = fakeAi();
    await tailor();
    await page.goto(srv.url + "/app#/tracker");
    // Downloading the resume isn't needed: the posting exists once tailored. Add it to the tracker by hand-export.
    await page.goto(srv.url + "/app#/resume/" + srv.env.DB.raw.prepare("SELECT id FROM tailored_resumes").get().id);
    const pdf = page.getByRole("region", { name: "Download" }).getByRole("button", { name: "Download PDF" });
    await expect.poll(() => pdf.isEnabled()).toBe(true);
    await Promise.all([page.waitForEvent("download"), pdf.click()]);
    await page.goto(srv.url + "/app#/tracker");
    const cardEl = page.locator(".app-card", { hasText: "Data Analyst" });
    await cardEl.getByRole("link", { name: "Write a cover letter" }).click();
    await page.getByRole("button", { name: "Write my cover letter" }).click();
    await page.waitForURL((u) => /^#\/cover-letter\/[0-9a-f-]{36}$/.test(u.hash));
    const letter = page.getByRole("article", { name: "Cover letter" });
    await letter.getByRole("button", { name: "Edit greeting" }).click();
    await letter.getByRole("textbox", { name: "Greeting" }).fill("Dear Mei Lin,");
    await letter.getByRole("button", { name: "Save" }).click();
    await visible(letter.getByText("Dear Mei Lin,"));
    await letter.getByRole("button", { name: "Edit greeting" }).click();
    await letter.getByRole("textbox", { name: "Greeting" }).fill("Dear https://spam.example");
    await letter.getByRole("button", { name: "Save" }).click();
    await visible(page.getByText(/Greeting must be up to 60 characters/));
  }, 120_000);
});
