// Public website, SEO and analytics: AT-P.1, P.5, P.6, P.7.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { buildSite, frontMatter, faqEntries, longDate, postText } from "../scripts/site-build.mjs";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { clearConfigCache } from "../src/config.js";
import { sendAppEvent, sendAuthEvent, sendAppPageView, scoreBucket, consentedClientId, ALLOWED_EVENTS } from "../src/analytics.js";

const layout = readFileSync(new URL("../templates/layout.html", import.meta.url), "utf8");
const config = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8"));
const realFiles = () => ["pages", "blog"].flatMap((d) => readdirSync(new URL(`../content/${d}/`, import.meta.url)).filter((n) => n.endsWith(".md"))
  .map((n) => ({ name: `${d}/${n}`, text: readFileSync(new URL(`../content/${d}/${n}`, import.meta.url), "utf8") })));
const pageFiles = () => realFiles().filter((f) => f.name.startsWith("pages/"));
const build = (files = realFiles()) => buildSite({ files, layout, config, today: "2026-12-28" });
const page = (site, path) => site.pages.find((p) => p.path === path);

describe("AT-P.1 pages, sitemap, robots", () => {
  it("every real page has its own title, description, canonical, OG tags; the template isn't published", () => {
    const site = build();
    expect(site.pages.map((p) => p.path).sort()).toEqual(["/", "/about", "/ats-resume-checker", "/ats-resume-template", "/blog", "/blog/ats-friendly-resume", "/blog/cca-on-resume", "/blog/contract-jobs-on-resume", "/blog/internship-cover-letter", "/blog/internship-resume-singapore", "/blog/ite-graduate-resume", "/blog/personal-details-on-resume-singapore", "/blog/retrenched-resume-singapore", "/blog/skills-for-student-resume", "/blog/cover-letter-singapore", "/blog/cv-vs-resume", "/blog/fresh-graduate-resume-singapore", "/blog/hobbies-and-interests-in-resume", "/blog/mid-career-resume-singapore", "/blog/national-service-on-resume", "/blog/part-time-job-on-resume", "/blog/poly-graduate-resume", "/blog/resume-format-singapore", "/blog/resume-objective-examples", "/blog/resume-summary-examples", "/blog/skills-to-put-on-resume", "/blog/tailor-resume-to-job-description", "/blog/tag/ats", "/blog/tag/career-change", "/blog/tag/fresh-graduates", "/blog/tag/job-applications", "/blog/tag/resume-format", "/blog/tag/resume-writing", "/cover-letter-template", "/edit-resume-online", "/faq", "/how-it-works", "/privacy", "/resume-examples", "/resume-examples/accounting-finance", "/resume-examples/career-change", "/resume-examples/data-analyst", "/resume-examples/engineer", "/resume-examples/marketing", "/resume-examples/poly-diploma", "/resume-examples/software-engineer", "/resume-examples/university-graduate", "/resume-templates"].sort());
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
    expect(locs).toEqual(["/", "/about", "/ats-resume-checker", "/ats-resume-template", "/blog", "/blog/ats-friendly-resume", "/blog/cca-on-resume", "/blog/contract-jobs-on-resume", "/blog/internship-cover-letter", "/blog/internship-resume-singapore", "/blog/ite-graduate-resume", "/blog/personal-details-on-resume-singapore", "/blog/retrenched-resume-singapore", "/blog/skills-for-student-resume", "/blog/cover-letter-singapore", "/blog/cv-vs-resume", "/blog/fresh-graduate-resume-singapore", "/blog/hobbies-and-interests-in-resume", "/blog/mid-career-resume-singapore", "/blog/national-service-on-resume", "/blog/part-time-job-on-resume", "/blog/poly-graduate-resume", "/blog/resume-format-singapore", "/blog/resume-objective-examples", "/blog/resume-summary-examples", "/blog/skills-to-put-on-resume", "/blog/tailor-resume-to-job-description", "/cover-letter-template", "/edit-resume-online", "/faq", "/how-it-works", "/privacy", "/resume-examples", "/resume-examples/accounting-finance", "/resume-examples/career-change", "/resume-examples/data-analyst", "/resume-examples/engineer", "/resume-examples/marketing", "/resume-examples/poly-diploma", "/resume-examples/software-engineer", "/resume-examples/university-graduate", "/resume-templates"].map((p) => "https://backedbyfacts.com" + p).sort());
    expect(site.robots).toBe("User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://backedbyfacts.com/sitemap.xml\n");
    expect(site.notFound).toContain('<meta name="robots" content="noindex">');
  });

  it("structured data: Organization + WebSite on Home, FAQPage on FAQ", () => {
    const site = build();
    const ld = (p) => [...p.html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const home = ld(page(site, "/"));
    const graph = home.find((x) => x["@graph"]);
    expect(graph).toBeTruthy();
    expect(graph["@graph"].map((x) => x["@type"])).toEqual(["Organization", "WebSite"]);
    const org = graph["@graph"].find((x) => x["@type"] === "Organization");
    expect(org.logo).toBe("https://backedbyfacts.com/icon-512.png");
    expect(org.sameAs).toEqual(["https://www.linkedin.com/company/backedbyfacts", "https://www.instagram.com/backedbyfactssg/"]);
    const app = home.find((x) => x["@type"] === "WebApplication");
    expect(app).toBeTruthy();
    expect(app.offers).toEqual({ "@type": "Offer", price: "0", priceCurrency: "SGD" });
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

  it("blog posts: published with Article data, listed on /blog and in the nav and sitemap, newest first", () => {
    const g = (slug, date, extra = "") => ({ name: `blog/${slug}.md`, text: `---\ntitle: ${slug} title\ndescription: About ${slug}, a guide for job seekers in Singapore with practical steps.\ndate: ${date}\n---\n## Hello\n\nText ${extra}` });
    const site = build([...pageFiles(), g("older-guide", "2026-11-01"), g("newer-guide", "2026-11-05")]);
    expect(page(site, "/blog").html.indexOf("newer-guide")).toBeLessThan(page(site, "/blog").html.indexOf("older-guide"));
    expect(page(site, "/blog/newer-guide").html).toContain('"@type":"Article"');
    expect(page(site, "/").html).toContain('<a href="/blog">Blog</a>');
    expect(site.sitemap).toContain("https://backedbyfacts.com/blog/older-guide</loc><lastmod>2026-11-01");
    // Without home_posts, home shows the newest posts automatically (at most 3), newest first.
    const unpinned = pageFiles().map((f) => (f.name === "pages/home.md" ? { ...f, text: f.text.replace(/^home_posts:.*\n/m, "") } : f));
    const many = build([...unpinned, ...["01", "02", "03", "04"].map((d) => g(`post-${d}`, `2026-11-${d}`))]);
    const tiles = [...page(many, "/").html.matchAll(/class="post-tile" href="([^"]+)"/g)].map((x) => x[1]);
    expect(tiles).toEqual(["/blog/post-04", "/blog/post-03", "/blog/post-02"]);
    // With home_posts set (the real home page), it shows exactly the pinned posts, in that order.
    const pinned = [...page(build(), "/").html.matchAll(/class="post-tile" href="([^"]+)"/g)].map((x) => x[1]);
    expect(pinned).toEqual(["/blog/national-service-on-resume", "/blog/personal-details-on-resume-singapore", "/blog/resume-format-singapore", "/blog/fresh-graduate-resume-singapore", "/blog/internship-resume-singapore", "/blog/cca-on-resume"]);
    expect(page(build(pageFiles()), "/").html).not.toContain("home-posts");
    // Footer: grouped links, the blog link only when there are posts, sticky sign-up button present.
    const home = page(site, "/").html;
    for (const label of ["Product", "Resources", "Company"]) expect(home).toContain(`<p class="footer-head">${label}</p>`);
    expect(home).toMatch(/<nav class="footer-col" aria-label="Resources">[\s\S]*<a href="\/blog">Blog<\/a>/);
    expect(page(build(pageFiles()), "/faq").html).not.toMatch(/footer-col[^]*href="\/blog"/);
    expect(home).toContain('class="btn btn-primary sticky-cta" data-cta-location="sticky" hidden>');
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
    expect(crumbs.itemListElement.map((i) => i.name)).toEqual(["Home", "Free resume templates for Singapore jobs", "Free ATS resume template (Word and PDF)"]);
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
  it("public pages allow GA + Cloudflare; the app allows no outside analytics and isn't indexed", async () => {
    const home = await get("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("<html>home</html>");
    expect(home.headers.get("content-security-policy")).toContain("script-src 'self' https://www.googletagmanager.com https://static.cloudflareinsights.com;");
    expect(home.headers.get("content-security-policy")).toMatch(/connect-src [^;]*https:\/\/cloudflareinsights\.com/);
    const app = await get("/app");
    expect(await app.text()).toBe("<html>app</html>");
    const csp = app.headers.get("content-security-policy");
    // Privacy policy: no Google code runs in the app, on /app or any address under it.
    expect(csp).toContain("script-src 'self';");
    for (const p of ["/app", "/app/", "/app/index.html", "/app/anything"]) {
      expect((await get(p)).headers.get("content-security-policy") || "", p).not.toMatch(/google|cloudflareinsights/i);
    }
    const shell = readFileSync("public/index.html", "utf8");
    expect(shell).not.toMatch(/<script[^>]*site\.js|googletagmanager|google-analytics|name="ga-id"/);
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

describe("AT-P.6 app events to GA4 (server-side, owner brief 2026-12-03)", () => {
  const gaEnv = { GA_MEASUREMENT_ID: "G-TEST123", GA_API_SECRET: "s3cret" };
  const req = (cookie, country) => {
    const r = new Request(ORIGIN + "/api/x", { headers: cookie ? { cookie } : {} });
    if (country) Object.defineProperty(r, "cf", { value: { country } });
    return r;
  };
  const fake = () => { const calls = []; const f = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: 204 }); }; f.calls = calls; return f; };
  const OK = "bbf_consent=granted; _ga=GA1.1.123456789.1700000000";
  const params = (f) => f.calls.map((c) => c.body.events[0].params);

  it("sends an allowed event with its checked parameters and the anonymous GA id; the event list is fixed", async () => {
    const f = fake();
    expect(await sendAppEvent(gaEnv, req(OK), null, "tailor_completed", { duration_ms: 8123, match_score_bucket: "70-100" }, f)).toBe(true);
    expect(f.calls).toEqual([{ url: "https://www.google-analytics.com/mp/collect?measurement_id=G-TEST123&api_secret=s3cret",
      body: { client_id: "123456789.1700000000", events: [{ name: "tailor_completed", params: { duration_ms: 8123, match_score_bucket: "70-100", engagement_time_msec: 1 } }] } }]);
    expect(ALLOWED_EVENTS).toEqual(["sign_up", "login", "resume_started", "jd_added", "tailor_started", "tailor_completed", "resume_downloaded", "cover_letter_created", "ats_check_completed", "file_download", "page_view"]);
  });

  it("only enum and bucket values get through; anything else (text, names, emails, ids) is dropped", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(OK), null, "resume_started", { source: "scratch", text: "Jane Tan, jane@example.com" }, f);
    await sendAppEvent(gaEnv, req(OK), null, "resume_started", { source: "my resume.pdf" }, f);
    await sendAppEvent(gaEnv, req(OK), null, "jd_added", { jd_source: "url", job: "Data Analyst at Kopi Co" }, f);
    await sendAppEvent(gaEnv, req(OK), null, "tailor_completed", { duration_ms: -5, match_score_bucket: "71" }, f);
    await sendAppEvent(gaEnv, req(OK), null, "resume_downloaded", { format: "docx", resume_id: "abc" }, f);
    await sendAppEvent(gaEnv, req(OK), null, "sign_up", { method: "email_link", email: "x@y.z" }, f);
    expect(params(f)).toEqual([
      { source: "scratch", engagement_time_msec: 1 },
      { engagement_time_msec: 1 },
      { jd_source: "url", engagement_time_msec: 1 },
      { engagement_time_msec: 1 },
      { format: "docx", engagement_time_msec: 1 },
      { method: "email_link", engagement_time_msec: 1 },
    ]);
    expect(JSON.stringify(f.calls)).not.toMatch(/Jane|example\.com|Kopi|abc|resume\.pdf/);
  });

  it("not sent: declined, no _ga cookie, unknown event, GA not configured", async () => {
    const f = fake();
    for (const [e, cookie, name] of [
      [gaEnv, "bbf_consent=denied; _ga=GA1.1.1.2", "login"], [gaEnv, "bbf_consent=granted", "login"], [gaEnv, "", "login"],
      [gaEnv, OK, "fact_added"], [gaEnv, OK, "resume_created"], [gaEnv, OK, "ats_check_run"],
      [{ GA_MEASUREMENT_ID: "G-X" }, OK, "login"], [{}, OK, "login"],
    ]) expect(await sendAppEvent(e, req(cookie), null, name, {}, f)).toBe(false);
    expect(f.calls).toHaveLength(0);
    expect(consentedClientId(req("bbf_consent=granted; _ga=evil"))).toBe(null);
  });

  it("consent: on by default outside Europe; in the EEA/UK/Switzerland only after Accept; Decline stops it everywhere", async () => {
    const f = fake();
    const ga = "_ga=GA1.1.42.1700000000";
    expect(await sendAppEvent(gaEnv, req(ga, "SG"), null, "login", {}, f)).toBe(true);
    expect(await sendAppEvent(gaEnv, req(ga, "DE"), null, "login", {}, f)).toBe(false); // no Accept yet
    expect(await sendAppEvent(gaEnv, req(ga, "GB"), null, "login", {}, f)).toBe(false);
    expect(await sendAppEvent(gaEnv, req(`bbf_consent=granted; ${ga}`, "DE"), null, "login", {}, f)).toBe(true);
    expect(await sendAppEvent(gaEnv, req(`bbf_consent=denied; ${ga}`, "SG"), null, "login", {}, f)).toBe(false);
    expect(f.calls).toHaveLength(2);
    expect(consentedClientId(req(ga, "FR"))).toBe(null); // the GA cookie isn't even read
  });

  it("ties the event to the visitor's GA session (both cookie formats), so GA4 can credit the visit's source", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(`${OK}; _ga_TEST123=GS1.1.1700000123.3.1.1700000200.0.0.0`), null, "tailor_started", {}, f);
    await sendAppEvent(gaEnv, req(`${OK}; _ga_TEST123=GS2.1.s1700000456$o3$g1$t1700000500$j0$l0$h0`), null, "tailor_started", {}, f);
    await sendAppEvent(gaEnv, req(`${OK}; _ga_OTHER=GS1.1.999.1.1.1.0.0.0; _ga_TEST123=junk`), null, "tailor_started", {}, f);
    expect(params(f)).toEqual([
      { engagement_time_msec: 1, session_id: "1700000123" },
      { engagement_time_msec: 1, session_id: "1700000456" },
      { engagement_time_msec: 1 }, // another property's cookie or a malformed one is ignored
    ]);
  });

  it("staff devices (bbf_internal cookie) are marked internal so GA4's internal-traffic filter drops them", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(`${OK}; bbf_internal=1`), null, "tailor_started", {}, f);
    await sendAppEvent(gaEnv, req(`${OK}; bbf_internal=0`), null, "tailor_started", {}, f);
    expect(params(f)).toEqual([{ engagement_time_msec: 1, traffic_type: "internal" }, { engagement_time_msec: 1 }]);
  });

  it("DebugView: only a browser marked with bbf_debug=1 sends debug_mode; the website script sets it only then", async () => {
    const f = fake();
    await sendAppEvent(gaEnv, req(`${OK}; bbf_debug=1`), null, "tailor_started", {}, f);
    await sendAppEvent(gaEnv, req(`${OK}; bbf_debug=0`), null, "tailor_started", {}, f);
    await sendAppEvent(gaEnv, req(OK), null, "tailor_started", {}, f);
    expect(params(f)).toEqual([{ engagement_time_msec: 1, debug_mode: 1 }, { engagement_time_msec: 1 }, { engagement_time_msec: 1 }]);
    const js = readFileSync("public/site.js", "utf8");
    // Three methods used together (see site.js comment):
    // 1. gtag("set", {debug_mode: true}) before the config
    // 2. debug_mode: true in the config object
    // 3. &debug_mode=1 on the script URL
    expect(js).toContain('gtag("set", { debug_mode: true })');
    expect(js).toContain("cfg.debug_mode = true");
    expect(js).toContain("&debug_mode=1");
    expect(js).toContain('"bbf_debug=" + (dbg[1] === "on" ? "1; Max-Age=86400"');
  });

  it("app screen views: route name only, as page_location and page_title; unknown routes and ids are refused", async () => {
    const f = fake();
    expect(await sendAppPageView(gaEnv, req(OK), null, "tailor", f)).toBe(true);
    for (const bad of ["resume/123e4567", "jane@example.com", "", "https://evil.example"]) expect(await sendAppPageView(gaEnv, req(OK), null, bad, f)).toBe(false);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].body.events[0]).toEqual({ name: "page_view", params: { page_location: "https://backedbyfacts.com/app#/tailor", page_title: "/app#/tailor", engagement_time_msec: 1 } });
  });

  it("match score buckets", () => {
    expect([null, 0, 39, 40, 69, 70, 100].map(scoreBucket)).toEqual(["none", "0-39", "0-39", "40-69", "40-69", "70-100", "70-100"]);
  });

  it("a failing GA call never breaks anything", async () => {
    const boom = async () => { throw new Error("down"); };
    expect(await sendAppEvent(gaEnv, req(OK), null, "login", {}, boom)).toBe(false);
  });

  it("sign_up on the first sign-in, login afterwards, with the method", async () => {
    Object.assign(env, gaEnv);
    const signIn = () => worker.fetch(new Request("http://localhost:8787/api/auth/dev", { method: "POST", headers: { origin: "http://localhost:8787", "content-type": "application/json" }, body: JSON.stringify({ email: "new@example.com" }) }), env, {});
    const r1 = await signIn();
    const f = fake();
    expect(await sendAuthEvent(env, req(OK), null, r1, "email_link", f)).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    const r2 = await signIn();
    expect(await sendAuthEvent(env, req(OK), null, r2, "google", f)).toBe(true);
    expect(f.calls.map((c) => [c.body.events[0].name, c.body.events[0].params.method])).toEqual([["sign_up", "email_link"], ["login", "google"]]);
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
    const site = buildSite({ files: realFiles(), layout, config, today: "2026-12-28", images });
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

describe("Task 3 (3 Dec 2026): blog CTAs, bylines, dates, sources", () => {
  const post = (path) => build().pages.find((p) => p.path === path).html;
  it("every post has its own call to action after the first section, marked as a body CTA", () => {
    for (const f of realFiles().filter((x) => x.name.startsWith("blog/") && !x.name.includes("/_"))) {
      const m = frontMatter(f.text).meta;
      expect(m.cta, f.name).toBeTruthy();
      const html = post(`/blog/${f.name.slice(5, -3)}`);
      const at = html.indexOf('<aside class="post-cta">');
      expect(at, f.name).toBeGreaterThan(0);
      expect(html.slice(at, at + 400)).toContain('<a href="/app" data-cta-location="body">');
      // After the first section: exactly one <h2> in the article before it.
      const article = html.slice(html.indexOf('<article class="card site-article">'), at);
      expect((article.match(/<h2[\s>]/g) || []).length, f.name).toBe(1);
    }
  });

  it("byline from the site setting, both dates, author as the Organization in JSON-LD", () => {
    const html = post("/blog/cv-vs-resume");
    expect(html).toMatch(/<span class="byline">By the Backed by Facts team<\/span> · First published <time datetime="2026-11-29">29 November 2026<\/time> · Updated <time datetime="\d{4}-\d{2}-\d{2}">/);
    expect(html).toContain('"author":{"@type":"Organization","name":"Backed by Facts","url":"https://backedbyfacts.com/"}');
    // Without git dates (as here), Updated falls back to the post's "updated" field, never before First published.
    const g = (date, updated) => ({ name: "blog/x.md", text: `---\ntitle: X title for a test post here\ndescription: About X, a guide for job seekers in Singapore with practical steps.\ndate: ${date}\nupdated: ${updated}\n---\n## A\n\nText` });
    const site = build([...pageFiles(), g("2026-11-20", "2026-11-10")]);
    expect(site.pages.find((p) => p.path === "/blog/x").html).toContain('Updated <time datetime="2026-11-20">');
  });

  it("git dates: Updated is the last commit that changed the text; front-matter-only edits don't count", () => {
    const f = { name: "blog/y.md", dates: { created: "2026-11-01", updated: "2026-11-15" },
      text: "---\ntitle: Y title for a test post here\ndescription: About Y, a guide for job seekers in Singapore with practical steps.\n---\n## A\n\nText" };
    const html = build([...pageFiles(), f]).pages.find((p) => p.path === "/blog/y").html;
    expect(html).toContain('First published <time datetime="2026-11-01">1 November 2026</time> · Updated <time datetime="2026-11-15">15 November 2026</time>');
  });

  it("rewording a post's closing promo line doesn't count as an update; changing its text does", () => {
    const a = "## A\n\nText\n\n---\n\n*Backed by Facts does one thing. [Try it free](/app).*\n";
    expect(postText(a)).toBe("## A\n\nText");
    expect(postText(a.replace("one thing", "another thing"))).toBe(postText(a));
    expect(postText(a.replace("Text", "New text"))).not.toBe(postText(a));
    expect(postText("A\n\n---\n\nB")).toBe("A\n\n---\n\nB");
  });

  it("\"How we checked this\" only on posts that cite outside sources, linking each source once", () => {
    const fmt = post("/blog/resume-format-singapore");
    expect(fmt).toMatch(/<p class="how-checked small"><strong>How we checked this:<\/strong>[^<]*: <a href="https:\/\/www\.tal\.sg[^"]*"[^>]*>TAFEP<\/a>/);
    expect(fmt).toMatch(/>PDPC<\/a>/);
    expect(fmt).toMatch(/>Ministry of Manpower<\/a>/);
    expect(post("/blog/cv-vs-resume")).not.toContain("how-checked");
  });
});

describe("Task 4 (3 Dec 2026): JSON-LD", () => {
  const ld = (site, path) => [...site.pages.find((p) => p.path === path).html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const types = (site, path) => ld(site, path).map((x) => x["@type"]);

  it("Organization (one, with an @id) on every page, including the 404", () => {
    const site = build();
    for (const p of site.pages) {
      const blocks = ld(site, p.path);
      // Homepage: Organization lives inside @graph; all other pages: standalone
      const orgs = blocks.flatMap((x) => x["@graph"] ? x["@graph"].filter((n) => n["@type"] === "Organization") : x["@type"] === "Organization" ? [x] : []);
      expect(orgs.length, p.path).toBe(1);
      expect(orgs[0]).toMatchObject({ "@id": "https://backedbyfacts.com/#organization", name: "Backed by Facts", url: "https://backedbyfacts.com/" });
    }
    expect(site.notFound).toContain('"@type":"Organization"');
  });

  it("home: Organization, WebSite and WebApplication, both pointing to the Organization", () => {
    const home = ld(build(), "/");
    // Homepage uses one @graph block (Organization + WebSite) + a standalone WebApplication
    const graph = home.find((x) => x["@graph"]);
    expect(graph).toBeTruthy();
    expect(graph["@graph"].map((x) => x["@type"])).toEqual(["Organization", "WebSite"]);
    const site = graph["@graph"].find((x) => x["@type"] === "WebSite");
    expect(site.publisher).toEqual({ "@id": "https://backedbyfacts.com/#organization" });
    const app = home.find((x) => x["@type"] === "WebApplication");
    expect(app).toBeTruthy();
    expect(app.provider).toEqual({ "@id": "https://backedbyfacts.com/#organization" });
  });

  it("each post: Article + BreadcrumbList with real values", () => {
    const site = build();
    const [, art, crumbs] = ld(site, "/blog/cv-vs-resume");
    expect(art["@type"]).toBe("Article");
    expect(art).toMatchObject({ url: "https://backedbyfacts.com/blog/cv-vs-resume", mainEntityOfPage: "https://backedbyfacts.com/blog/cv-vs-resume", datePublished: "2026-11-29T09:00:00+08:00" });
    expect(art.dateModified).toMatch(/^\d{4}-\d{2}-\d{2}T09:00:00\+08:00$/);
    // Same day as the visible dates.
    const html = build().pages.find((p) => p.path === "/blog/cv-vs-resume").html;
    expect(html).toContain(`Updated <time datetime="${art.dateModified.slice(0, 10)}">`);
    expect(art.headline).toBeTruthy();
    expect(art.image).toBe("https://backedbyfacts.com/img/blog/cv-vs-resume.png");
    expect(crumbs["@type"]).toBe("BreadcrumbList");
    expect(crumbs.itemListElement.at(-1).item).toBe("https://backedbyfacts.com/blog/cv-vs-resume");
  });

  it("FAQPage from a page's own Questions section, word for word; none on pages without one", () => {
    const site = build();
    const faq = ld(site, "/ats-resume-template").find((x) => x["@type"] === "FAQPage");
    expect(faq.mainEntity.map((q) => q.name)).toEqual(["Will this template get my resume past every ATS?", "Word or PDF?", "Can I use it in Google Docs or Pages?", "How long should my resume be?", "Is it really free?", "Which resume template is best for ATS?", "Can I use this as an ATS CV template?"]);
    expect(faq.mainEntity[4].acceptedAnswer.text).toBe("Yes. No sign-up, no email address, no watermark.");
    expect(ld(site, "/ats-resume-checker").find((x) => x["@type"] === "FAQPage").mainEntity[0].name).toBe("Is it really free?");
    expect(types(site, "/privacy")).not.toContain("FAQPage");
    expect(types(site, "/blog/ats-friendly-resume")).toContain("FAQPage");
    expect(types(site, "/blog/cv-vs-resume")).toContain("FAQPage");
    // A post with a Questions section gets FAQPage too.
    const post = { name: "blog/q.md", text: "---\ntitle: Q title for a test post here\ndescription: About Q, a guide for job seekers in Singapore with practical steps.\ndate: 2026-11-01\n---\n## A\n\nText\n\n## Questions\n\n**Is it free?** Yes.\n\n**Not a question** no.\n" };
    const s2 = build([...pageFiles(), post]);
    expect(ld(s2, "/blog/q").find((x) => x["@type"] === "FAQPage").mainEntity).toEqual([{ "@type": "Question", name: "Is it free?", acceptedAnswer: { "@type": "Answer", text: "Yes." } }]);
  });

  it("ATS checker: a free WebApplication pointing to the Organization; other inner pages have none", () => {
    const site = build();
    const app = ld(site, "/ats-resume-checker").find((x) => x["@type"] === "WebApplication");
    expect(app).toMatchObject({ url: "https://backedbyfacts.com/ats-resume-checker", isAccessibleForFree: true, operatingSystem: "Any (web browser)",
      offers: { "@type": "Offer", price: "0", priceCurrency: "SGD" }, provider: { "@id": "https://backedbyfacts.com/#organization" } });
    expect(types(site, "/ats-resume-template")).not.toContain("WebApplication");
  });
});

describe("Task 5 (3 Dec 2026): home title", () => {
  it("leads with the main search term and Singapore, within 60 characters; the note comment isn't published", () => {
    const html = build().pages.find((p) => p.path === "/").html;
    expect(html).toContain("<title>AI Resume Tailor for Singapore Jobs | Backed by Facts</title>");
    expect("AI Resume Tailor for Singapore Jobs | Backed by Facts".length).toBeLessThanOrEqual(60);
    expect(html).not.toContain("2026-12-03: home title changed");
  });
});
