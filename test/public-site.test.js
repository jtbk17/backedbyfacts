// Public website, SEO and analytics: AT-P.1, P.5, P.6, P.7.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { buildSite, frontMatter, faqEntries, longDate } from "../scripts/site-build.mjs";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { clearConfigCache } from "../src/config.js";
import { sendAppEvent, sendAuthEvent, consentedClientId, ALLOWED_EVENTS } from "../src/analytics.js";

const layout = readFileSync(new URL("../templates/layout.html", import.meta.url), "utf8");
const config = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8"));
const realFiles = () => ["pages", "blog"].flatMap((d) => readdirSync(new URL(`../content/${d}/`, import.meta.url)).filter((n) => n.endsWith(".md"))
  .map((n) => ({ name: `${d}/${n}`, text: readFileSync(new URL(`../content/${d}/${n}`, import.meta.url), "utf8") })));
const pageFiles = () => realFiles().filter((f) => f.name.startsWith("pages/"));
const build = (files = realFiles()) => buildSite({ files, layout, config, today: "2026-11-29" });
const page = (site, path) => site.pages.find((p) => p.path === path);

describe("AT-P.1 pages, sitemap, robots", () => {
  it("every real page has its own title, description, canonical, OG tags; the template isn't published", () => {
    const site = build();
    expect(site.pages.map((p) => p.path).sort()).toEqual(["/", "/ats-resume-checker", "/ats-resume-template", "/blog", "/blog/ats-friendly-resume", "/blog/cover-letter-singapore", "/blog/cv-vs-resume", "/blog/fresh-graduate-resume-singapore", "/blog/hobbies-and-interests-in-resume", "/blog/resume-format-singapore", "/blog/resume-objective-examples", "/blog/resume-summary-examples", "/blog/skills-to-put-on-resume", "/blog/tailor-resume-to-job-description", "/blog/tag/ats", "/blog/tag/career-change", "/blog/tag/fresh-graduates", "/blog/tag/job-applications", "/blog/tag/resume-format", "/blog/tag/resume-writing", "/edit-resume-online", "/faq", "/how-it-works", "/privacy", "/resume-examples", "/resume-examples/accounting-finance", "/resume-examples/career-change", "/resume-examples/data-analyst", "/resume-examples/engineer", "/resume-examples/marketing", "/resume-examples/software-engineer", "/resume-templates"].sort());
    const titles = new Set();
    for (const p of site.pages) {
      const title = /<title>([^<]+)<\/title>/.exec(p.html)[1];
      expect(titles.has(title)).toBe(false);
      titles.add(title);
      expect(p.html).toMatch(/<meta name="description" content="[^"]{50,}">/);
      expect(p.html).toContain(`<link rel="canonical" href="https://backedbyfacts.com${p.path === "/" ? "/" : p.path}">`);
      // Blog posts share their own cover image; every other page the site-wide one.
      const post = /^\/blog\/(?!tag\/)[^/]+$/.exec(p.path);
      expect(p.html).toContain(`<meta property="og:image" content="https://backedbyfacts.com${post ? `/img/blog/${p.path.split("/").pop()}.png` : "/og.png"}">`);
      expect(p.html).toContain('<meta name="ga-id" content="G-BXJ13QR0EQ">');
      expect(p.html).not.toMatch(/\{\{\w+\}\}/); // no unfilled placeholders
      expect(p.html).not.toMatch(/DRAFT|HOW TO WRITE/); // <!-- notes --> removed
    }
    expect(site.pages.some((p) => p.html.includes("your-guide-name"))).toBe(false);
  });

  it("no broken internal links: every link points to a real page or file", () => {
    const site = build();
    const paths = new Set(site.pages.map((p) => p.path));
    const bad = [];
    for (const p of site.pages) {
      for (const [, href] of p.html.matchAll(/href="(\/[^"#?]*)/g)) {
        if (href === "/app" || paths.has(href)) continue;
        if (existsSync(new URL(`../public${href}`, import.meta.url))) continue; // styles, icons, downloads, images
        bad.push(`${p.path} → ${href}`);
      }
      for (const [, src] of p.html.matchAll(/src="(\/[^"]+)"/g)) if (!existsSync(new URL(`../public${src}`, import.meta.url))) bad.push(`${p.path} → ${src}`);
    }
    expect(bad).toEqual([]);
  });

  it("every page's title is at most 60 characters and its description 50 to 160 (what Google shows)", () => {
    const tooLong = [];
    for (const f of realFiles().filter((x) => !x.name.includes("/_"))) {
      const m = frontMatter(f.text).meta;
      if ((m.title || "").length > 60) tooLong.push(`${f.name} title ${m.title.length}`);
      if ((m.description || "").length > 160 || (m.description || "").length < 50) tooLong.push(`${f.name} description ${(m.description || "").length}`);
    }
    // Pages the build writes itself (blog index, 404) too.
    for (const p of build().pages) {
      const t = /<title>([^<]*)<\/title>/.exec(p.html)[1].replace(/&amp;/g, "&");
      if (t.length > 60) tooLong.push(`${p.path} title ${t.length}`);
      const d = /<meta name="description" content="([^"]*)">/.exec(p.html)[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
      if (d.length > 160 || d.length < 50) tooLong.push(`${p.path} description ${d.length}`);
    }
    expect(tooLong).toEqual([]);
  });

  it("sitemap lists exactly the public pages; robots allows them, blocks /api/, points to the sitemap", () => {
    const site = build();
    const locs = [...site.sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort();
    expect(locs).toEqual(["/", "/ats-resume-checker", "/ats-resume-template", "/blog", "/blog/ats-friendly-resume", "/blog/cover-letter-singapore", "/blog/cv-vs-resume", "/blog/fresh-graduate-resume-singapore", "/blog/hobbies-and-interests-in-resume", "/blog/resume-format-singapore", "/blog/resume-objective-examples", "/blog/resume-summary-examples", "/blog/skills-to-put-on-resume", "/blog/tailor-resume-to-job-description", "/edit-resume-online", "/faq", "/how-it-works", "/privacy", "/resume-examples", "/resume-examples/accounting-finance", "/resume-examples/career-change", "/resume-examples/data-analyst", "/resume-examples/engineer", "/resume-examples/marketing", "/resume-examples/software-engineer", "/resume-templates"].map((p) => "https://backedbyfacts.com" + p).sort());
    expect(site.robots).toBe("User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://backedbyfacts.com/sitemap.xml\n");
    expect(site.notFound).toContain('<meta name="robots" content="noindex">');
  });

  it("structured data: Organization + WebSite on Home, FAQPage on FAQ", () => {
    const site = build();
    const ld = (p) => [...p.html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const home = ld(page(site, "/"));
    expect(home.map((x) => x["@type"])).toEqual(["Organization", "WebSite", "WebApplication"]);
    expect(home[2].offers).toEqual({ "@type": "Offer", price: "0", priceCurrency: "SGD" });
    expect(home[0].logo).toBe("https://backedbyfacts.com/icon-512.png");
    // Inner pages get breadcrumbs
    const crumbs = ld(page(site, "/how-it-works")).find((x) => x["@type"] === "BreadcrumbList");
    expect(crumbs.itemListElement.map((i) => i.item)).toEqual(["https://backedbyfacts.com/", "https://backedbyfacts.com/how-it-works"]);
    // The hero screenshot has its size set (no layout shift) and real alt text
    expect(page(site, "/").html).toMatch(/<img src="\/img\/resume-demo\.png" alt="A tailored resume[^"]+" width="728" height="756" fetchpriority="high"/);
    const faq = ld(page(site, "/faq")).find((x) => x["@type"] === "FAQPage");
    expect(faq["@type"]).toBe("FAQPage");
    expect(faq.mainEntity.length).toBeGreaterThanOrEqual(8);
    expect(faq.mainEntity[0]).toMatchObject({ "@type": "Question", name: "Is Backed by Facts free?", acceptedAnswer: { "@type": "Answer" } });
  });

  it("blog posts: published with BlogPosting data, listed on /blog and in the nav and sitemap, newest first", () => {
    const g = (slug, date, extra = "") => ({ name: `blog/${slug}.md`, text: `---\ntitle: ${slug} title\ndescription: About ${slug}, a guide for job seekers in Singapore with practical steps.\ndate: ${date}\n---\n## Hello\n\nText ${extra}` });
    const site = build([...pageFiles(), g("older-guide", "2026-11-01"), g("newer-guide", "2026-11-05")]);
    expect(page(site, "/blog").html.indexOf("newer-guide")).toBeLessThan(page(site, "/blog").html.indexOf("older-guide"));
    expect(page(site, "/blog/newer-guide").html).toContain('"@type":"BlogPosting"');
    expect(page(site, "/").html).toContain('<a href="/blog">Blog</a>');
    expect(site.sitemap).toContain("https://backedbyfacts.com/blog/older-guide</loc><lastmod>2026-11-01");
    // Home shows the newest posts automatically (at most 3), newest first, and its lastmod follows them.
    const many = build([...pageFiles(), ...["01", "02", "03", "04"].map((d) => g(`post-${d}`, `2026-11-${d}`))]);
    const tiles = [...page(many, "/").html.matchAll(/class="post-tile" href="([^"]+)"/g)].map((x) => x[1]);
    expect(tiles).toEqual(["/blog/post-04", "/blog/post-03", "/blog/post-02"]);
    expect(page(build(pageFiles()), "/").html).not.toContain("home-posts");
    // Footer: grouped links, the blog link only when there are posts, sticky sign-up button present.
    const home = page(site, "/").html;
    for (const label of ["Product", "Resources", "Company"]) expect(home).toContain(`<p class="footer-head">${label}</p>`);
    expect(home).toMatch(/<nav class="footer-col" aria-label="Resources">[\s\S]*<a href="\/blog">Blog<\/a>/);
    expect(page(build(pageFiles()), "/faq").html).not.toMatch(/footer-col[^]*href="\/blog"/);
    expect(home).toContain('class="btn btn-primary sticky-cta" data-event="sticky_cta_click" hidden>');
    // No posts yet → no Blog link and no empty /blog page.
    expect(build(pageFiles()).pages.some((p) => p.path === "/blog")).toBe(false);
    expect(page(build(pageFiles()), "/").html).not.toContain('href="/blog"');
  });

  it("blog tags: chips on posts and /blog, a page per tag; tag pages are never indexed or in the sitemap", () => {
    const g = (slug, tags) => ({ name: `blog/${slug}.md`, text: `---\ntitle: ${slug} title\ndescription: About ${slug}, a guide for job seekers in Singapore with practical steps.\ndate: 2026-11-01\ntags: ${tags}\n---\n## Hello\n\nText` });
    const site = build([...pageFiles(), g("a-post", "Big Topic, Small Topic"), g("b-post", "Big Topic"), g("c-post", "Big Topic")]);
    const post = page(site, "/blog/a-post").html;
    expect(post).toContain('<a class="tag-chip" href="/blog/tag/big-topic">Big Topic</a>');
    expect(post).toContain('"keywords":"Big Topic, Small Topic"');
    expect(post).toContain('"image":"https://backedbyfacts.com/img/blog/a-post.png"');
    expect(post).toMatch(/<figure class="post-cover"><picture><source srcset="\/img\/blog\/a-post\.webp" type="image\/webp"><img src="\/img\/blog\/a-post\.png" alt="" width="1200" height="630"/);
    expect(page(site, "/blog").html).toContain('href="/blog/tag/small-topic">Small Topic <span class="muted">(1)</span>');
    const big = page(site, "/blog/tag/big-topic").html;
    expect(big).toContain('<meta name="robots" content="noindex, follow">');
    expect((big.match(/class="post-card"/g) || []).length).toBe(3);
    expect(page(site, "/blog/tag/small-topic").html).toContain('<meta name="robots" content="noindex, follow">');
    expect(site.sitemap).not.toContain("/blog/tag/");
    expect(site.sitemap).not.toContain("/blog/tag/small-topic");
    // Every real post has a cover image file and at least one tag.
    for (const f of realFiles().filter((x) => x.name.startsWith("blog/") && !x.name.includes("/_"))) {
      expect(frontMatter(f.text).meta.tags, f.name).toBeTruthy();
      expect(existsSync(new URL(`../public/img/blog/${f.name.slice(5, -3)}.png`, import.meta.url)), f.name).toBe(true);
    }
  });

  it("every image's declared size matches the real file's shape (no stretched or squashed pictures)", () => {
    const bad = [];
    for (const p of build().pages) {
      for (const [, src, w, h] of p.html.matchAll(/<img src="(\/[^"]+\.png)"[^>]*? width="(\d+)" height="(\d+)"/g)) {
        const buf = readFileSync(new URL(`../public${src}`, import.meta.url));
        const [fw, fh] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
        if (Math.abs(fw / fh - w / h) > 0.01 * (fw / fh)) bad.push(`${p.path} ${src} says ${w}x${h}, file is ${fw}x${fh}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("raw HTML in Markdown is shown, never run; javascript: links are dropped; headings get ids", () => {
    const site = build([{ name: "pages/x.md", text: "---\ntitle: X\ndescription: d\npath: /x\n---\n## Website analytics\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [ok](/faq) [ext](https://example.com)" }]);
    const html = page(site, "/x").html;
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain('<a href="/faq">ok</a>');
    expect(html).toContain('<a href="https://example.com" rel="noopener" target="_blank">ext</a>');
    expect(html).toContain('<h2 id="website-analytics">');
  });

  it("refuses a Markdown link in front matter (it would show as text); breadcrumbs follow a page's parent hub", () => {
    const text = ["---", "title: X", "description: d", "lead: See [this](/faq)", "path: /x", "---", "Body"].join("\n");
    expect(() => buildSite({ files: [{ name: "pages/x.md", text }], layout, config, today: "2026-11-29" })).toThrow(/Markdown link/);
    const site = build();
    const crumbs = [...page(site, "/ats-resume-template").html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "BreadcrumbList");
    expect(crumbs.itemListElement.map((i) => i.name)).toEqual(["Home", "Free resume templates", "Free ATS-friendly resume template"]);
  });

  it("refuses a blog post dated after the build day", () => {
    const post = (date) => ({ name: "blog/x.md", text: `---
title: X
description: d
date: ${date}
---
Body` });
    expect(() => buildSite({ files: [post("2026-12-01")], layout, config, today: "2026-11-29" })).toThrow(/after today/);
    expect(() => buildSite({ files: [post("2026-11-29")], layout, config, today: "2026-11-29" })).not.toThrow();
  });

  it("front matter and FAQ helpers", () => {
    expect([longDate("2026-11-30"), longDate("2026-01-05"), longDate("soon")]).toEqual(["30 November 2026", "5 January 2026", "soon"]);
    expect(frontMatter("---\ntitle: A: B\nPath: /x\nh1: Big\n---\nbody")).toEqual({ meta: { title: "A: B", path: "/x", h1: "Big" }, body: "body" });
    expect(faqEntries("<h2>Q1?</h2><p>A <b>1</b></p><h2>Q2?</h2><p>A2</p>")).toEqual([{ q: "Q1?", a: "A 1" }, { q: "Q2?", a: "A2" }]);
  });

  it("the GA4 id is the same for the website and the server", () => {
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    expect(/GA_MEASUREMENT_ID = "([^"]+)"/.exec(toml)[1]).toBe(config.gaMeasurementId);
  });
});

// ---------------------------------------------------------------- routing (AT-P.5, P.7)

const ORIGIN = "https://backedbyfacts.com";
const FILES = {
  "/index.html": "<html>home</html>", "/how-it-works/index.html": "<html>how</html>", "/privacy/index.html": "<html>privacy</html>",
  "/app/index.html": "<html>app</html>", "/404.html": "<html>not found page</html>", "/styles.css": "body{}", "/site.js": "1", "/img/x.webp": "img",
};
let env;
beforeEach(() => {
  clearConfigCache();
  env = {
    DB: createD1(), DEV_LOGIN: "1",
    ASSETS: { fetch: async (req) => { const p = new URL(req.url).pathname; return p in FILES ? new Response(FILES[p], { headers: { "content-type": p.endsWith(".css") ? "text/css" : "text/html" } }) : new Response("nope", { status: 404 }); } },
  };
});
const get = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, { waitUntil: () => {} });

describe("AT-P.5 / P.7 routing and security rules", () => {
  it("public pages allow Google Analytics; the app never does and isn't indexed", async () => {
    const home = await get("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("<html>home</html>");
    expect(home.headers.get("content-security-policy")).toContain("script-src 'self' https://www.googletagmanager.com https://static.cloudflareinsights.com;");
    expect(home.headers.get("content-security-policy")).toMatch(/connect-src [^;]*https:\/\/cloudflareinsights\.com/);
    const app = await get("/app");
    expect(await app.text()).toBe("<html>app</html>");
    const csp = app.headers.get("content-security-policy");
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toMatch(/google|cloudflareinsights/);
    expect(app.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const api = await get("/api/me");
    expect(api.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
  });

  it("clean addresses: one URL per page (301s)", async () => {
    for (const [from, to] of [["/how-it-works/", "/how-it-works"], ["/privacy.html", "/privacy"], ["/index.html", "/"], ["/app/", "/app"], ["/app/index.html", "/app"], ["/how-it-works/index.html", "/how-it-works"]]) {
      const r = await get(from, { redirect: "manual" });
      expect([from, r.status, r.headers.get("location")]).toEqual([from, 301, ORIGIN + to]);
    }
    expect((await get("/how-it-works")).status).toBe(200);
  });

  it("unknown pages and files are a real 404 with the 404 page", async () => {
    for (const p of ["/nope", "/guides/missing", "/nope.css"]) {
      const r = await get(p);
      expect([p, r.status]).toEqual([p, 404]);
      expect(await r.text()).toBe("<html>not found page</html>");
    }
    expect((await get("/styles.css")).status).toBe(200);
  });

  it("one address: www and http both go to https://backedbyfacts.com (301), keeping the path", async () => {
    for (const from of ["https://www.backedbyfacts.com/faq?x=1", "http://backedbyfacts.com/faq?x=1", "http://www.backedbyfacts.com/faq?x=1"]) {
      const r = await worker.fetch(new Request(from), env, {});
      expect([from, r.status, r.headers.get("location")]).toEqual([from, 301, "https://backedbyfacts.com/faq?x=1"]);
    }
    // https pages tell browsers to always use https (HSTS)
    expect((await get("/faq")).headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    // local development isn't redirected
    expect((await worker.fetch(new Request("http://localhost:8787/api/me"), env, {})).status).toBe(401);
  });
});

// ---------------------------------------------------------------- server-side app events (AT-P.6)

describe("AT-P.6 app events to GA4", () => {
  const gaEnv = { GA_MEASUREMENT_ID: "G-TEST123", GA_API_SECRET: "s3cret" };
  const req = (cookie) => new Request(ORIGIN + "/api/x", { headers: cookie ? { cookie } : {} });
  const fake = () => { const calls = []; const f = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: 204 }); }; f.calls = calls; return f; };
  const OK = "bbf_consent=granted; _ga=GA1.1.123456789.1700000000";

  it("sends only an allowed event name and the anonymous GA id", async () => {
    const f = fake();
    expect(await sendAppEvent(gaEnv, req(OK), null, "resume_created", f)).toBe(true);
    expect(f.calls).toEqual([{ url: "https://www.google-analytics.com/mp/collect?measurement_id=G-TEST123&api_secret=s3cret",
      body: { client_id: "123456789.1700000000", events: [{ name: "resume_created", params: { engagement_time_msec: 1 } }] } }]);
    expect(ALLOWED_EVENTS).toEqual(["sign_up", "login", "import_completed", "tailor_started", "resume_created", "resume_downloaded", "cover_letter_created"]); // each one listed in the privacy policy
  });

  it("not sent: declined, no _ga cookie (e.g. Europe before Accept), unknown event, GA not configured", async () => {
    const f = fake();
    for (const [e, cookie, name] of [
      [gaEnv, "bbf_consent=denied; _ga=GA1.1.1.2", "login"], [gaEnv, "bbf_consent=granted", "login"], [gaEnv, "", "login"],
      [gaEnv, OK, "fact_added"], [{ GA_MEASUREMENT_ID: "G-X" }, OK, "login"], [{}, OK, "login"],
    ]) expect(await sendAppEvent(e, req(cookie), null, name, f)).toBe(false);
    expect(f.calls).toHaveLength(0);
    expect(consentedClientId(req("bbf_consent=granted; _ga=evil"))).toBe(null);
  });

  it("no choice yet but Google set _ga (analytics on by default outside Europe) → sent; declined → never", async () => {
    const f = fake();
    expect(await sendAppEvent(gaEnv, req("_ga=GA1.1.42.1700000000"), null, "login", f)).toBe(true);
    expect(f.calls[0].body.client_id).toBe("42.1700000000");
    expect(consentedClientId(req("bbf_consent=denied; _ga=GA1.1.42.1700000000"))).toBe(null);
  });

  it("ties the event to the visitor's GA session (both cookie formats), so GA4 can credit the visit's source", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(`${OK}; _ga_TEST123=GS1.1.1700000123.3.1.1700000200.0.0.0`), null, "sign_up", f);
    await sendAppEvent(gaEnv, req(`${OK}; _ga_TEST123=GS2.1.s1700000456$o3$g1$t1700000500$j0$l0$h0`), null, "sign_up", f);
    await sendAppEvent(gaEnv, req(`${OK}; _ga_OTHER=GS1.1.999.1.1.1.0.0.0; _ga_TEST123=junk`), null, "sign_up", f);
    expect(f.calls.map((c) => c.body.events[0].params)).toEqual([
      { engagement_time_msec: 1, session_id: "1700000123" },
      { engagement_time_msec: 1, session_id: "1700000456" },
      { engagement_time_msec: 1 }, // another property's cookie or a malformed one is ignored
    ]);
  });

  it("staff devices (bbf_internal cookie) are marked internal so GA4's internal-traffic filter drops them", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(`${OK}; bbf_internal=1`), null, "resume_created", f);
    await sendAppEvent(gaEnv, req(`${OK}; bbf_internal=0`), null, "resume_created", f);
    expect(f.calls[0].body.events[0].params).toEqual({ engagement_time_msec: 1, traffic_type: "internal" });
    expect(f.calls[1].body.events[0].params).toEqual({ engagement_time_msec: 1 });
  });

  it("a failing GA call never breaks anything", async () => {
    const boom = async () => { throw new Error("down"); };
    expect(await sendAppEvent(gaEnv, req(OK), null, "login", boom)).toBe(false);
  });

  it("sign_up on the first sign-in, login afterwards", async () => {
    Object.assign(env, gaEnv);
    const signIn = () => worker.fetch(new Request("http://localhost:8787/api/auth/dev", { method: "POST", headers: { origin: "http://localhost:8787", "content-type": "application/json" }, body: JSON.stringify({ email: "new@example.com" }) }), env, {});
    const r1 = await signIn();
    const f = fake();
    expect(await sendAuthEvent(env, req(OK), null, r1, f)).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    const r2 = await signIn();
    expect(await sendAuthEvent(env, req(OK), null, r2, f)).toBe(true);
    expect(f.calls.map((c) => c.body.events[0].name)).toEqual(["sign_up", "login"]);
    expect(JSON.stringify(f.calls)).not.toMatch(/new@example\.com|u_/);
  });
});

describe("PageSpeed fixes", () => {
  it("every page offers WebP copies of our PNG images in every size, and every file it names exists", () => {
    // The same list scripts/build.mjs makes: each WebP with its width.
    const images = new Map();
    const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]));
    for (const f of walk("../public/img/").filter((x) => x.endsWith(".webp"))) {
      const sized = /-(480|960)\.webp$/.exec(f);
      images.set(f.slice("../public".length), sized ? Number(sized[1]) : readFileSync(new URL(f.replace(/\.webp$/, ".png"), import.meta.url)).readUInt32BE(16));
    }
    const site = buildSite({ files: realFiles(), layout, config, today: "2026-11-29", images });
    const missing = [];
    let pictures = 0;
    for (const p of site.pages) {
      for (const [, set] of p.html.matchAll(/srcset="([^"]+)"/g)) {
        pictures++;
        for (const entry of set.split(",")) {
          const [src, w] = entry.trim().split(/\s+/);
          if (!existsSync(new URL(`../public${src}`, import.meta.url))) missing.push(`${p.path} → ${src}`);
          if (!/^\d+w$/.test(w || "")) missing.push(`${p.path} → ${src} has no width`);
        }
      }
      // No bare <img> of one of our PNGs left outside a <picture>.
      for (const m of p.html.matchAll(/(<source [^>]*>)?<img src="(\/img\/[^"]+\.png)"/g)) if (!(m[1] || "").includes('type="image/webp"')) missing.push(`${p.path} bare ${m[2]}`);
    }
    expect(pictures).toBeGreaterThan(30);
    expect(missing).toEqual([]);
    // Phones get a small file: the home screenshot offers 480, 960 and full size.
    const home = site.pages.find((x) => x.path === "/").html;
    expect(home).toContain('srcset="/img/resume-demo-480.webp 480w, /img/resume-demo-960.webp 960w, /img/resume-demo.webp 1456w" sizes="(min-width: 900px) 520px, calc(100vw - 32px)"');
    // Blog cards only offer the small thumbnail.
    const blogPage = site.pages.find((x) => x.path === "/blog").html;
    expect(blogPage).not.toMatch(/img\/blog\/[a-z-]+-960\.webp/);
    expect(blogPage).toMatch(/srcset="\/img\/blog\/[a-z-]+-480\.webp 480w"/);
    // The blog list uses small thumbnails, and loads the first one straight away.
    const blog = build().pages.find((x) => x.path === "/blog").html;
    expect(blog).toMatch(/<source srcset="\/img\/blog\/[a-z-]+-480\.webp" type="image\/webp"><img src="\/img\/blog\/[a-z-]+\.png" alt="" width="240" height="126" fetchpriority="high"/);
    expect((blog.match(/fetchpriority="high"/g) || []).length).toBe(1);
  });

  it("images may be kept by the browser for a day; pages and styles are always re-checked", async () => {
    expect((await get("/img/x.webp")).headers.get("cache-control")).toBe("public, max-age=86400");
    expect((await get("/styles.css")).headers.get("cache-control")).toBeNull();
    expect((await get("/")).headers.get("cache-control")).toBeNull();
  });

  it("the site script doesn't hold up the page", () => {
    expect(layout).toContain('<script src="/site.js" defer></script>');
  });
});
