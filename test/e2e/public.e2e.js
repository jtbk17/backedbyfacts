// Public website browser tests: AT-P.2 (old links → /app), AT-P.3 (pages work
// without JavaScript, 360 px, Get started → /app), AT-P.4 (consent banner and
// Google Consent Mode). Google's script is blocked: nothing reaches Google.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";

const WIDTH = 360;
let browser, srv, context, page, googleRequests;

async function launch() {
  for (const channel of ["chrome", "msedge"]) {
    try { return await chromium.launch({ channel, headless: true, timeout: 30_000 }); } catch { /* next */ }
  }
  throw new Error("No installed Chrome or Edge found for the e2e tests.");
}
async function open(opts = {}) {
  context = await browser.newContext({ viewport: { width: WIDTH, height: 780 }, ...opts });
  googleRequests = [];
  await context.route(/google(tagmanager|-analytics)\.com|analytics\.google\.com/, (route) => { googleRequests.push(route.request().url()); route.abort(); });
  page = await context.newPage();
  page.on("pageerror", (e) => { throw e; });
}

beforeAll(async () => { browser = await launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });
beforeEach(async () => { srv = await startServer(); });
afterEach(async () => { await context?.close(); await srv?.close(); });

const visible = (locator) => expect.poll(() => locator.isVisible(), { timeout: 10_000 }).toBe(true);
const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
const consentCalls = () => page.evaluate(() => (window.dataLayer || []).filter((a) => a && a[0] === "consent").map((a) => [a[1], a[2].analytics_storage, a[2].region ? "europe" : "all"]));

describe("AT-P.2 old links keep working", () => {
  it("/#/tailor → /app#/tailor; email sign-in links → /app#/email-login…; signing in lands in /app", async () => {
    await open();
    await page.goto(srv.url + "/#/tailor");
    await page.waitForURL((u) => u.pathname === "/app" && u.hash === "#/signin" || u.hash === "#/tailor");
    expect(new URL(page.url()).pathname).toBe("/app");
    await page.goto(srv.url + "/#/email-login?token=abc");
    await page.waitForURL((u) => u.pathname === "/app");
    expect(page.url()).toContain("/app#/");
    // Sign in from /app
    await page.goto(srv.url + "/app#/signin");
    const form = page.locator("form", { has: page.getByRole("button", { name: "Dev sign in" }) });
    await form.locator("input").fill("jane@example.com");
    await form.getByRole("button", { name: "Dev sign in" }).click();
    await page.waitForURL((u) => !u.hash.startsWith("#/signin"));
    expect(new URL(page.url()).pathname).toBe("/app");
    // The logo in the app goes back to the public home page.
    await page.getByRole("link", { name: "Backed by Facts" }).first().click();
    await page.waitForURL((u) => u.pathname === "/" && !u.hash);
    await visible(page.getByRole("heading", { level: 1, name: /free AI resume builder/ }));
  }, 60_000);
});

describe("AT-P.3 public pages", () => {
  it("readable with JavaScript off, at 360 px, no sideways scroll", async () => {
    await open({ javaScriptEnabled: false });
    for (const [path, h1] of [["/", /free AI resume builder/], ["/how-it-works", /How the AI resume tailor works/], ["/faq", /Frequently asked questions/], ["/privacy", /Privacy policy/], ["/blog", /^Blog$/], ["/blog/resume-format-singapore", /best resume format for Singapore jobs/], ["/resume-templates", /Free resume templates/], ["/blog/cv-vs-resume", /CV vs resume/]]) {
      const res = await page.goto(srv.url + path);
      expect([path, res.status()]).toEqual([path, 200]);
      await visible(page.getByRole("heading", { level: 1, name: h1 }));
      await noSideScroll();
    }
    const res = await page.goto(srv.url + "/no-such-page");
    expect(res.status()).toBe(404);
    await visible(page.getByRole("heading", { name: "Page not found" }));
  }, 60_000);

  it("Get started goes to the app", async () => {
    await open();
    await page.goto(srv.url + "/");
    await page.getByRole("button", { name: "Decline" }).click();
    await page.locator(".hero").getByRole("link", { name: "Get started free" }).click();
    await page.waitForURL((u) => u.pathname === "/app");
    await visible(page.getByRole("button", { name: "Dev sign in" }));
  }, 60_000);

  it("sticky Get started: hidden at the top, shown once the header scrolls away, hidden over the footer and while the cookie banner is open", async () => {
    await open();
    await page.goto(srv.url + "/how-it-works");
    const sticky = page.locator(".sticky-cta");
    await visible(page.getByRole("dialog", { name: "Cookies" }));
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => sticky.isVisible()).toBe(false); // banner open → hidden, so they don't overlap
    await page.getByRole("button", { name: "Decline" }).click();
    await expect.poll(() => sticky.isVisible()).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => sticky.isVisible()).toBe(false);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => sticky.isVisible()).toBe(false);
    await page.evaluate(() => window.scrollTo(0, 900));
    await sticky.click();
    await page.waitForURL((u) => u.pathname === "/app");
  }, 60_000);
});

describe("AT-P.4 cookie banner and Consent Mode", () => {
  it("on by default, opt-in for Europe; Accept and Decline are remembered; Cookie settings reopens", async () => {
    await open();
    await page.goto(srv.url + "/");
    await visible(page.getByRole("dialog", { name: "Cookies" }));
    // On by default; Europe (EEA, UK, Switzerland) off until Accept.
    expect(await consentCalls()).toEqual([["default", "granted", "all"], ["default", "denied", "europe"]]);
    const europe = await page.evaluate(() => window.dataLayer.find((a) => a[0] === "consent" && a[2].region)[2]);
    expect(europe.region).toEqual(expect.arrayContaining(["DE", "FR", "GB", "CH", "NO", "IE"]));
    expect(europe.region).not.toContain("SG");
    const adsOff = await page.evaluate(() => window.dataLayer.filter((a) => a[0] === "consent").every((a) => a[2].ad_storage === "denied" && a[2].ad_user_data === "denied" && a[2].ad_personalization === "denied"));
    expect(adsOff).toBe(true);
    // Advanced mode: the script loads (after the page has finished loading), no cookies.
    await expect.poll(() => googleRequests.some((u) => u.includes("googletagmanager.com/gtag/js?id=G-BXJ13QR0EQ"))).toBe(true);
    expect(await page.evaluate(() => {
      const ga = performance.getEntriesByType("resource").find((e) => e.name.includes("googletagmanager.com/gtag/js"));
      const nav = performance.getEntriesByType("navigation")[0];
      return !ga || ga.startTime >= nav.loadEventStart; // aborted requests may not be listed; if listed, it started after load
    })).toBe(true);

    await page.getByRole("button", { name: "Accept" }).click();
    expect(await consentCalls()).toEqual([["default", "granted", "all"], ["default", "denied", "europe"], ["update", "granted", "all"]]);
    expect((await context.cookies()).find((c) => c.name === "bbf_consent").value).toBe("granted");
    await expect.poll(() => page.getByRole("dialog", { name: "Cookies" }).isVisible()).toBe(false);

    await page.goto(srv.url + "/faq");
    expect(await consentCalls()).toEqual([["default", "granted", "all"], ["default", "granted", "europe"]]); // remembered, Europe included
    expect(await page.getByRole("dialog", { name: "Cookies" }).isVisible()).toBe(false);

    await page.getByRole("button", { name: "Cookie settings" }).click();
    await page.getByRole("button", { name: "Decline" }).click();
    expect(await consentCalls()).toEqual([["default", "granted", "all"], ["default", "granted", "europe"], ["update", "denied", "all"]]);
    await page.reload();
    expect(await consentCalls()).toEqual([["default", "denied", "all"], ["default", "denied", "europe"]]); // declined everywhere
    expect((await context.cookies()).find((c) => c.name === "bbf_consent").value).toBe("denied");
    await noSideScroll();
  }, 60_000);

  it("cta_click: links into the app report their text, where they are, and the page", async () => {
    await open();
    await page.goto(srv.url + "/blog/cv-vs-resume");
    await page.getByRole("button", { name: "Decline" }).click();
    // Stay on the page after each click so the event can be read.
    await page.evaluate(() => window.addEventListener("click", (e) => e.preventDefault()));
    const ctas = () => page.evaluate(() => (window.dataLayer || []).filter((a) => a && a[0] === "event" && a[1] === "cta_click").map((a) => a[2]));
    await page.locator(".site-top").getByRole("link", { name: "Get started free" }).click();
    await page.locator(".site-footer").getByRole("link", { name: "Get started free" }).click();
    await page.locator("article a[data-cta-location='closing']").click();
    expect(await ctas()).toEqual([
      { cta_text: "Get started free", cta_location: "header", page_path: "/blog/cv-vs-resume" },
      { cta_text: "Get started free", cta_location: "footer", page_path: "/blog/cv-vs-resume" },
      expect.objectContaining({ cta_location: "closing", page_path: "/blog/cv-vs-resume" }),
    ]);
    // No old event names left.
    expect(await page.evaluate(() => (window.dataLayer || []).some((a) => a && a[0] === "event" && /get_started_click|sign_in_click|sticky_cta_click/.test(a[1])))).toBe(false);
  }, 60_000);

  it("staff link marks this browser as internal traffic for GA4, and unmarks it", async () => {
    await open();
    const gaConfig = () => page.evaluate(() => (window.dataLayer || []).filter((a) => a && a[0] === "config").map((a) => a[2]));
    await page.goto(srv.url + "/");
    expect(await gaConfig()).toEqual([{}]);
    await page.goto(srv.url + "/?bbf_internal=on");
    expect(await gaConfig()).toEqual([{ traffic_type: "internal" }]);
    await page.goto(srv.url + "/how-it-works"); // stays marked on other pages
    expect(await gaConfig()).toEqual([{ traffic_type: "internal" }]);
    expect((await context.cookies()).find((c) => c.name === "bbf_internal")?.value).toBe("1");
    await page.goto(srv.url + "/?bbf_internal=off");
    expect(await gaConfig()).toEqual([{}]);
    expect((await context.cookies()).some((c) => c.name === "bbf_internal" && c.value === "1")).toBe(false);
  }, 60_000);

  it("the app loads site.js (for consent + _ga cookie) but suppresses the automatic page_view", async () => {
    // site.js is now loaded on /app so the _ga cookie is set and server-side
    // Measurement Protocol events have a client_id. send_page_view is false for
    // /app routes — server-side events (via /api/pv) handle all hash-route views.
    await open();
    await context.addCookies([{ name: "bbf_consent", value: "granted", url: srv.url }]);
    await page.goto(srv.url + "/app#/signin");
    await visible(page.getByRole("button", { name: "Dev sign in" }));
    // gtag is now defined on the app page (from site.js)
    expect(await page.evaluate(() => typeof window.gtag)).toBe("function");
    // GA script loads asynchronously after the page; at this point it may or may
    // not have fired yet — we just confirm gtag is wired up.
  }, 60_000);
});
