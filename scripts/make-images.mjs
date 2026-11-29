// One-off: render the public site's images with the installed Chrome/Edge.
//   public/img/resume-demo.png  real app screenshot (made-up person, fake AI)
//   public/icon-192.png, public/icon-512.png, public/apple-touch-icon.png
// Run after `node scripts/build.mjs`:  node scripts/make-images.mjs
// Re-run when the app's look changes. Nothing here reaches any AI or Google.

import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { startServer } from "../test/e2e/server.mjs";
import { seedBank } from "../test/helpers.js";

let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
if (!browser) throw new Error("No Chrome or Edge found");
mkdirSync("public/img", { recursive: true });

// ---- icons (Google shows a site icon next to search results; needs a raster image)
const svg = readFileSync("public/favicon.svg", "utf8");
for (const [file, size] of [["public/icon-192.png", 192], ["public/icon-512.png", 512], ["public/apple-touch-icon.png", 180]]) {
  const p = await browser.newPage({ viewport: { width: size, height: size } });
  await p.setContent(`<body style="margin:0">${svg.replace("<svg", `<svg width="${size}" height="${size}"`)}</body>`);
  await p.screenshot({ path: file, omitBackground: true });
  await p.close();
}

// ---- product screenshot: a demo person tailors a demo job
const srv = await startServer();
const text = (input) => (input.messages || []).map((m) => m.content).join("\n");
srv.ai.reply = (model, input) => {
  if (/You read a job posting/.test(text(input))) {
    return { title: "Marketing Executive", company: "Peranakan Home", seniority: "junior", must_have_skills: ["SEO", "Google Analytics", "Meta Ads"], nice_to_have_skills: ["HubSpot"], responsibilities: [], keywords: [] };
  }
  return {
    summary: [{ text: "Digital marketer who grew organic traffic by about 35% in a year at Lion City Retail", kind: "claim", facts: ["F1"] }],
    roles: [{ role: "R1", bullets: [
      { text: "Grew organic website traffic by about 35% in a year with an SEO content plan", kind: "claim", facts: ["F1"] },
      { text: "Managed a $8,000 monthly Meta Ads budget across 3 product lines", kind: "claim", facts: ["F2"] },
      { text: "Built Google Analytics 4 dashboards to report campaign results", kind: "claim", facts: ["F3"] },
      { text: "Led HubSpot email campaigns for 12 product launches", kind: "claim", facts: ["F4"] },
    ] }],
    projects: [], certifications: [], skills: [{ group: "Skills", items: ["SEO", "Google Analytics", "Meta Ads", "Canva"] }], coverage: [],
  };
};
const ctx = await browser.newContext({ viewport: { width: 760, height: 1000 }, deviceScaleFactor: 2, colorScheme: "light" });
const page = await ctx.newPage();
await page.goto(srv.url + "/app#/signin");
const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
await form.locator("input").fill("demo@example.com");
await form.getByRole("button", { name: "Dev sign in" }).click();
await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
await seedBank(srv.env.DB, "demo@example.com", {
  profile: { name: "Mei Ling Tan", location: "Singapore", phone: "+65 9000 0000" },
  roles: [{ id: "R1", title: "Digital Marketing Executive", org: "Lion City Retail", dates: "2022 – Present" }],
  facts: [
    { kind: "R1", text: "Grew organic website traffic by about 35% in a year with an SEO content plan", skills: ["SEO"] },
    { kind: "R1", text: "Managed a monthly Meta Ads budget of $8,000 across 3 product lines", skills: ["Meta Ads"] },
    { kind: "R1", text: "Set up Google Analytics 4 dashboards for campaign reporting", skills: ["Google Analytics"] },
    { kind: "R1", text: "Ran 12 email campaigns a quarter in Mailchimp", skills: ["Mailchimp"] },
  ],
  skills: ["SEO", "Google Analytics", "Meta Ads", "Canva"],
});
await page.goto(srv.url + "/app#/tailor");
await page.getByRole("textbox", { name: "Job description" }).fill([
  "Marketing Executive, Peranakan Home (made-up company)",
  "",
  "What you'll do:",
  "- Plan and run SEO and paid social campaigns for our online store",
  "- Report on campaign results each month",
  "",
  "Requirements:",
  "- 2+ years in digital marketing",
  "- SEO, Google Analytics, Meta Ads",
  "- HubSpot is a plus",
].join("\n"));
await page.evaluate(() => { for (const el of document.querySelectorAll(".feedback-fab")) el.style.display = "none"; });
// Step 2 on /how-it-works: pasting a job
await page.locator("section.card", { has: page.getByRole("textbox", { name: "Job description" }) }).screenshot({ path: "public/img/how-job.png" });
await page.getByRole("button", { name: "Tailor my resume" }).click();
await page.waitForURL((u) => u.hash.startsWith("#/resume/"));
await page.locator(".line", { hasText: "Grew organic website traffic" }).getByRole("button").first().click();
await page.locator(".line-panel").waitFor();
// (the app's security policy blocks injected <style>, so hide extras directly)
await page.evaluate(() => { for (const el of document.querySelectorAll(".feedback-fab, .export-bar, .back-row")) el.style.display = "none"; });
const card = page.locator("section.card", { has: page.locator(".resume") });
await card.screenshot({ path: "public/img/resume-demo.png" }); // PNG: smaller than JPEG for text

// Editing a line (for /edit-resume-online)
await page.locator(".line", { hasText: "Built Google Analytics 4 dashboards" }).getByRole("button").first().click();
await page.locator(".line", { hasText: "Built Google Analytics 4 dashboards" }).getByRole("button", { name: "Edit" }).click();
await page.evaluate(() => { for (const el of document.querySelectorAll(".feedback-fab, .export-bar, .back-row")) el.style.display = "none"; });
await page.locator(".r-role").first().screenshot({ path: "public/img/edit-line.png" });

// Steps 4 and 5 on /how-it-works: the match score, the gap finder, and the download bar
await page.evaluate(() => { for (const el of document.querySelectorAll(".export-bar")) el.style.display = ""; });
await page.locator("section.score-card").screenshot({ path: "public/img/how-score.png" });
await page.locator("section.card", { has: page.getByRole("heading", { name: "What the job asks for" }) }).screenshot({ path: "public/img/how-gaps.png" });
await page.locator(".export-bar").evaluate((el) => { el.style.position = "static"; });
await page.locator(".export-bar").screenshot({ path: "public/img/how-download.png" });

// The review screen after an upload (for /edit-resume-online)
const pending = (text, extra = {}) => ({ kind: "R1", text, confidence: "needs_review", source: "resume_import", ...extra });
await seedBank(srv.env.DB, "demo@example.com", {
  profile: { name: "Mei Ling Tan" },
  roles: [{ id: "R1", title: "Digital Marketing Executive", org: "Lion City Retail", dates: "2022 – Present" }],
  facts: [
    pending("Grew organic website traffic by about 35% in a year with an SEO content plan"),
    pending("Managed a monthly Meta Ads budget of $8,000 across 3 product lines"),
    pending("Set up Google Analytics 4 dashboards for campaign reporting"),
  ],
});
await page.goto(srv.url + "/app#/review");
await page.getByRole("heading", { name: "Review your facts" }).waitFor();
await page.evaluate(() => { for (const el of document.querySelectorAll(".feedback-fab")) el.style.display = "none"; });
await page.getByRole("region", { name: "Digital Marketing Executive, Lion City Retail" }).screenshot({ path: "public/img/review-facts.png" });
await browser.close();
await srv.close();
console.log("wrote icons and screenshots in public/img");
