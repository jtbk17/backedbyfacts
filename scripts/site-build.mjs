// Public website builder: Markdown in content/ → static HTML pages, sitemap,
// robots.txt and a 404 page. Pure (no file writes) so tests can check it;
// scripts/build.mjs writes the result into dist/.
//
// Page front matter (between --- lines):  title, description, h1, lead, path,
// schema (home | faq), robots. Blog posts also: date, updated, author.
// Files whose name starts with "_" are never published (e.g. the template).
// Raw HTML inside Markdown is shown as text, never run; <!-- notes --> are removed.

import { Marked } from "marked";

export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// WebP files that exist, with their widths ("/img/x-480.webp" → 480). Set by buildSite
// from `images` (scripts/build.mjs reads them from public/img). Without it (some tests),
// pages name a single WebP.
let IMAGES = null;
/**
 * <img> for a site image, offering WebP copies first when it's one of our PNGs
 * (scripts/make-webp.mjs makes x.webp, x-480.webp and x-960.webp). With the list of real
 * files, every size is offered and the browser picks the one that fits `sizes`
 * (how wide the picture is shown). `attrs` is the rest of the <img> tag.
 */
export function pic(src, attrs, { thumb = false, sizes = "100vw" } = {}) {
  const img = `<img src="${escapeHtml(src)}"${attrs}>`;
  if (!/^\/img\/.+\.png$/.test(src)) return img;
  const base = src.replace(/\.png$/, "");
  if (!IMAGES) return `<picture><source srcset="${escapeHtml(base + (thumb ? "-480.webp" : ".webp"))}" type="image/webp">${img}</picture>`;
  // Thumbnails (blog cards and tiles) only ever need the small version.
  const candidates = thumb ? [`${base}-480.webp`] : [`${base}-480.webp`, `${base}-960.webp`, `${base}.webp`];
  const set = candidates.filter((f) => IMAGES.has(f)).map((f) => `${f} ${IMAGES.get(f)}w`);
  return set.length ? `<picture><source type="image/webp" srcset="${escapeHtml(set.join(", "))}" sizes="${sizes}">${img}</picture>` : img;
}
export const slugify = (s) => String(s).toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/gi, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Split "---\nkey: value\n---\nbody". Values are plain text (no quotes needed). */
export function frontMatter(src) {
  const text = String(src).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (kv) {
      let val = kv[2].trim();
      // Strip surrounding quotes that Decap CMS adds for values with special chars
      if (val.length >= 2 && ((val[0] === '"' && val.at(-1) === '"') || (val[0] === "'" && val.at(-1) === "'"))) {
        val = val.slice(1, -1);
      }
      meta[kv[1].toLowerCase()] = val;
    }
  }
  return { meta, body: m[2] };
}

/**
 * A post's text without its closing "Backed by Facts ... Try it free" line, so
 * rewording that promo doesn't make the post look newly updated.
 */
export const postText = (body) => String(body).replace(/\n(?:---|\*\*\*)\n+[*_]+Backed by Facts[^\n]*\s*$/, "").trim();

function makeMarked() {
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      html(token) { return escapeHtml(token.text); }, // raw HTML is shown, never run
      heading(token) {
        const inner = this.parser.parseInline(token.tokens);
        return `<h${token.depth} id="${slugify(inner)}">${inner}</h${token.depth}>\n`;
      },
      image(token) {
        const src = String(token.href || "");
        if (!/^(https:|\/)/i.test(src)) return escapeHtml(token.text || "");
        // ![alt](/img/x.png "728x756") sets the image's size, so the page doesn't jump as it loads.
        const size = /^(\d+)x(\d+)$/.exec(String(token.title || ""));
        const dims = size ? ` width="${size[1]}" height="${size[2]}"` : "";
        return pic(src, ` alt="${escapeHtml(token.text || "")}"${dims} loading="lazy" decoding="async"`,
          { sizes: src.startsWith("/img/templates/") ? "(min-width: 600px) 520px, calc(100vw - 64px)" : "(min-width: 900px) 800px, calc(100vw - 64px)" });
      },
      link(token) {
        const inner = this.parser.parseInline(token.tokens);
        const href = String(token.href || "");
        if (!/^(https?:|mailto:|\/|#)/i.test(href)) return inner; // no javascript: etc.
        const ext = /^https?:/i.test(href) && !href.startsWith("https://backedbyfacts.com");
        return `<a href="${escapeHtml(href)}"${ext ? ' rel="noopener" target="_blank"' : ""}>${inner}</a>`;
      },
    },
  });
  return marked;
}

// Names for the official sources posts link to (anything else shows its web address).
const SOURCE_NAMES = { "www.pdpc.gov.sg": "PDPC", "pdpc.gov.sg": "PDPC", "www.tal.sg": "TAFEP", "tal.sg": "TAFEP", "www.mom.gov.sg": "Ministry of Manpower", "mom.gov.sg": "Ministry of Manpower",
  "www.mindef.gov.sg": "MINDEF", "cmpb.gov.sg": "CMPB", "www.ns.gov.sg": "OneNS", "ask.gov.sg": "AskGov", "file.go.gov.sg": "NS employer handbook",
  "www.ite.edu.sg": "ITE", "skillsfuture.gov.sg": "SkillsFuture", "www.swda.gov.sg": "SkillsFuture Jobseeker Support", "resources.workable.com": "Workable" };

/**
 * "How we checked this" (owner brief 2026-12-03): one line linking the outside sources a
 * post cites, only for posts that cite any. `checked` (front matter) can say more.
 */
export function howChecked(html, checked) {
  const seen = new Map();
  for (const [, href] of html.matchAll(/<a href="(https?:\/\/[^"]+)"[^>]*rel="noopener"/g)) {
    const host = new URL(href.replace(/&amp;/g, "&")).host;
    if (!seen.has(host)) seen.set(host, href);
  }
  if (!seen.size) return "";
  const links = [...seen].map(([host, href]) => `<a href="${href}" rel="noopener" target="_blank">${escapeHtml(SOURCE_NAMES[host] || host)}</a>`).join(", ");
  return `<p class="how-checked small"><strong>How we checked this:</strong> ${escapeHtml(checked || "we used the sources linked in this post")}: ${links}.</p>`;
}

/** The post's own call to action, placed after its first section (data-cta-location="body"). */
export function withPostCta(html, m) {
  if (!m.cta) return html;
  const cta = `<aside class="post-cta"><p>${escapeHtml(m.cta)} <a href="/app" data-cta-location="body">${escapeHtml(m.cta_link || "Try it free →")}</a></p></aside>\n`;
  const heads = [...html.matchAll(/<h2[\s>]/g)];
  const at = heads.length >= 2 ? heads[1].index : html.length;
  return html.slice(0, at) + cta + html.slice(at);
}

/**
 * Analytics (cta_click): links into the app inside a page's text say where they
 * are. The last one is the page's "closing" call to action; the others are "body".
 * A link that already says where it is keeps its own value.
 */
export function markCtas(html) {
  const re = /<a href="\/app(?:[#?/][^"]*)?"(?![^>]*data-cta-location)/g;
  const all = [...html.matchAll(re)];
  let i = 0;
  return html.replace(re, (m) => `${m} data-cta-location="${++i === all.length ? "closing" : "body"}"`);
}

const plain = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();

/** FAQPage entries from "## Question" headings and the text under each. */
export function faqEntries(html) {
  const out = [];
  const re = /<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|$)/g;
  let m;
  while ((m = re.exec(html)) !== null) out.push({ q: plain(m[1]), a: plain(m[2]) });
  return out.filter((e) => e.q && e.a);
}

/**
 * FAQPage entries from a "## Questions" (or "## Frequently asked questions") section
 * where each paragraph starts with a bold question: "**Is it free?** Yes, ...".
 * Only the questions and answers written on the page (owner brief 2026-12-03).
 */
export function qaEntries(html) {
  const sec = /<h2[^>]*>\s*(?:Questions|Frequently asked questions|FAQ)\s*<\/h2>([\s\S]*?)(?=<h2|$)/i.exec(html);
  if (!sec) return [];
  return [...sec[1].matchAll(/<p><strong>([^<]*\?)<\/strong>([\s\S]*?)<\/p>/g)]
    .map(([, q, a]) => ({ q: plain(q), a: plain(a) }))
    .filter((e) => e.q && e.a);
}

const faqPage = (entries) => ({ "@context": "https://schema.org", "@type": "FAQPage",
  mainEntity: entries.map((e) => ({ "@type": "Question", name: e.q, acceptedAnswer: { "@type": "Answer", text: e.a } })) });

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-11-30" → "30 November 2026" (UK style); anything else is shown as given. */
/**
 * "2026-11-29" → "2026-11-29T09:00:00+08:00" for Article JSON-LD (owner request 2026-12-03):
 * the same date as the visible one, at a fixed 09:00 Singapore time (posts only record
 * the day). Anything not a plain date is returned unchanged.
 */
export const sgTime = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? `${d}T09:00:00+08:00` : String(d));

export const longDate = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d)); return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(d); };

const breadcrumbs = (origin, items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList",
  itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: origin + (path === "/" ? "/" : path) })) });

const jsonLd = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

/**
 * @param files   [{ name: "pages/home.md" | "blog/x.md", text }]
 * @param layout  templates/layout.html
 * @param config  site.config.json
 * @param today   "YYYY-MM-DD" (lastmod fallback)
 * @returns { pages: [{ path, file, html, lastmod, inSitemap }], sitemap, robots, notFound }
 */
export function buildSite({ files, layout, config, today, images = null }) {
  IMAGES = images instanceof Map ? images : null;
  const marked = makeMarked();
  const origin = config.origin.replace(/\/$/, "");
  const year = today.slice(0, 4);
  const docs = files
    .filter((f) => /\.md$/.test(f.name) && !/(^|\/)_/.test(f.name))
    .map((f) => {
      const { meta, body } = frontMatter(f.text);
      const isGuide = f.name.startsWith("blog/");
      const slug = f.name.replace(/^.*\//, "").replace(/\.md$/, "");
      const path = isGuide ? `/blog/${slugify(slug)}` : (meta.path || `/${slugify(slug)}`);
      const html = markCtas(marked.parse(body.replace(/<!--[\s\S]*?-->/g, "")));
      return { meta, html, isGuide, path, dates: f.dates || null };
    });
  // Front-matter fields are shown as plain text: a Markdown link there would show its brackets.
  for (const d of docs) {
    for (const k of ["title", "description", "h1", "lead"]) {
      if (/\]\(/.test(String(d.meta[k] || ""))) throw new Error(`${d.path}: "${k}" contains a Markdown link; put links in the body instead.`);
    }
  }
  // No post may claim a date after the build day (it would show as published in the future).
  for (const d of docs.filter((x) => x.isGuide)) {
    for (const k of ["date", "updated"]) {
      if (d.meta[k] && String(d.meta[k]) > today) throw new Error(`${d.path}: "${k}: ${d.meta[k]}" is after today (${today}). Use the real date.`);
    }
  }
  const guides = docs.filter((d) => d.isGuide).sort((a, b) => String(b.meta.date || "").localeCompare(String(a.meta.date || "")));
  // Post dates (owner brief 2026-12-03): first published = the post's date (or when git
  // first saw it); updated = the last git commit that changed its text, else the "updated"
  // field. Never earlier than first published.
  for (const g of guides) {
    g.published = g.meta.date || (g.dates && g.dates.created) || today;
    const upd = [g.dates && g.dates.updated, g.meta.updated].filter(Boolean).sort().at(-1) || g.published;
    g.modified = upd > g.published ? upd : g.published;
  }
  const HOME_POSTS = 3; // how many of the newest posts the home page shows

  // Organization on every page (owner brief 2026-12-03); other data points to it by @id.
  const orgId = origin + "/#organization";
  const organization = { "@context": "https://schema.org", "@type": "Organization", "@id": orgId, name: config.name, url: origin + "/",
    logo: origin + "/icon-512.png", email: config.contactEmail, areaServed: "SG" };
  const render = ({ path, title, description, ogTitle, body, ld = [], robots = "index, follow", ogType = "website", ogImage = "/og.png", ogImageAlt = "Backed by Facts: tailor your resume to any job, every line backed by facts", noOrgSchema = false }) => {
    const canonical = origin + (path === "/" ? "/" : path);
    const vars = {
      title: escapeHtml(title), description: escapeHtml(description), canonical: escapeHtml(canonical), robots,
      ogType, siteName: escapeHtml(config.name), ogTitle: escapeHtml(ogTitle || title), origin: escapeHtml(origin),
      ogImage: escapeHtml(origin + ogImage), ogImageAlt: escapeHtml(ogImageAlt),
      gaId: escapeHtml(config.gaMeasurementId || ""), contact: escapeHtml(config.contactEmail), year,
      jsonld: (noOrgSchema ? ld : [organization, ...ld]).map(jsonLd).join("\n"), body,
      navHow: path === "/how-it-works" ? ' aria-current="page"' : "",
      navFaq: path === "/faq" ? ' aria-current="page"' : "",
      navTemplates: path === "/resume-templates" || path === "/ats-resume-template" ? ' aria-current="page"' : "",
      navExamples: path.startsWith("/resume-examples") ? ' aria-current="page"' : "",
      footerBlog: guides.length ? '<a href="/blog">Blog</a>' : "",
      navBlog: guides.length ? `<a href="/blog"${path.startsWith("/blog") ? ' aria-current="page"' : ""}>Blog</a>` : "",
    };
    return layout.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? String(vars[k]) : ""));
  };

  const pages = [];
  const add = (path, html, lastmod, inSitemap = true) => pages.push({ path, file: path === "/" ? "index.html" : `${path.slice(1)}/index.html`, html, lastmod, inSitemap });

  for (const d of docs.filter((x) => !x.isGuide)) {
    const m = d.meta;
    const ld = [];
    if (m.schema === "home") {
      // One @graph block: Organization + WebSite. sameAs populated once social profiles are known.
      ld.push({ "@context": "https://schema.org", "@graph": [
        { "@type": "Organization", "@id": orgId, name: config.name, url: origin + "/",
          logo: origin + "/icon-512.png", email: config.contactEmail, sameAs: ["https://www.linkedin.com/company/backedbyfacts", "https://www.instagram.com/backedbyfactssg/"] },
        { "@type": "WebSite", name: config.name, url: origin + "/", inLanguage: "en-SG", publisher: { "@id": orgId } },
      ]});
      ld.push({ "@context": "https://schema.org", "@type": "WebApplication", name: config.name, url: origin + "/app",
        applicationCategory: "BusinessApplication", operatingSystem: "Any (web browser)", inLanguage: "en-SG",
        description: m.description, image: origin + "/img/resume-demo.png",
        offers: { "@type": "Offer", price: "0", priceCurrency: "SGD" }, provider: { "@id": orgId },
        featureList: ["Tailors your resume to a job description with AI", "Checks every line against your own facts", "Job match score and gap finder", "ATS-friendly PDF and Word downloads"] });
    } else {
      // "parent: /resume-templates" puts the page under its hub in the breadcrumb.
      const parent = m.parent && docs.find((x) => !x.isGuide && x.path === m.parent);
      ld.push(breadcrumbs(origin, [["Home", "/"], ...(parent ? [[parent.meta.h1 || parent.meta.title, parent.path]] : []), [m.h1 || m.title, d.path]]));
    }
    // The free ATS checker is a tool in its own right: free, no sign-up, runs in the browser.
    if (m.widget === "ats-checker") {
      ld.push({ "@context": "https://schema.org", "@type": "WebApplication", name: "Free ATS Resume Checker", url: origin + d.path,
        applicationCategory: "BusinessApplication", operatingSystem: "Any (web browser)", browserRequirements: "Requires JavaScript",
        inLanguage: "en-SG", isAccessibleForFree: true, description: m.description,
        offers: { "@type": "Offer", price: "0", priceCurrency: "SGD" }, provider: { "@id": orgId },
        featureList: ["Checks whether software can read your resume text", "Checks contact details, section headings, dates and layout",
          "Lists which of a job ad's tools and skills your resume shows", "Runs in your browser: your resume isn't uploaded"] });
    }
    // FAQPage: /faq from its "## Question" headings; any other page from a "## Questions" section.
    const qa = m.schema === "faq" ? faqEntries(d.html) : qaEntries(d.html);
    if (qa.length) ld.push(faqPage(qa));
    const heroImg = m.hero_image
      ? `<figure class="hero-shot">${pic(m.hero_image, ` alt="${escapeHtml(m.hero_alt || "")}" width="${Number(m.hero_width) || 728}" height="${Number(m.hero_height) || 756}" fetchpriority="high" decoding="async"`, { sizes: "(min-width: 900px) 520px, calc(100vw - 32px)" })}${m.hero_caption ? `<figcaption class="muted small">${escapeHtml(m.hero_caption)}</figcaption>` : ""}</figure>`
      : "";
    const hero = m.schema === "home"
      ? `<section class="hero"><div class="hero-text"><h1>${escapeHtml(m.h1 || m.title)}</h1>${m.lead ? `<p class="lead">${escapeHtml(m.lead)}</p>` : ""}<p class="hero-cta"><a class="btn btn-primary btn-lg" href="/app" data-cta-location="hero">Get started free</a> <a class="btn btn-lg" href="/how-it-works">How it works</a></p>${m.hero_note ? `<p class="muted small">${escapeHtml(m.hero_note)}</p>` : ""}</div>${heroImg}</section>`
      : `<header class="page-head"><h1>${escapeHtml(m.h1 || m.title)}</h1>${m.lead ? `<p class="lead">${escapeHtml(m.lead)}</p>` : ""}</header>`;
    // "widget: ats-checker" puts the free checker above the page text (script: public/checker.js).
    const widget = m.widget === "ats-checker"
      ? `<section class="card checker" aria-label="ATS resume checker"><div id="ats-checker"><noscript><p>The checker runs in your browser and needs JavaScript turned on.</p></noscript><p class="muted">Loading the checker…</p></div></section>\n<script type="module" src="/checker.js"></script>\n`
      : "";
    // Home: pinned slugs from home_posts front matter, or newest HOME_POSTS as fallback.
    const homePosts = m.schema === "home"
      ? (m.home_posts
        ? String(m.home_posts).split(/\s*,\s*/).map((slug) => guides.find((g) => g.path.endsWith(`/${slug}`))).filter(Boolean)
        : guides.slice(0, HOME_POSTS))
      : [];
    const latest = homePosts.length
      ? `\n<section class="card home-posts" aria-labelledby="latest-posts"><div class="home-posts-head"><h2 id="latest-posts">Resume tips</h2><a href="/blog">All articles →</a></div><ul class="post-grid">${homePosts.map((g) => {
          const when = g.modified;
          return `<li><a class="post-tile" href="${g.path}">${pic(`/img/blog/${g.path.split("/").pop()}.png`, ` alt="" width="1200" height="630" loading="lazy" decoding="async"`, { thumb: true, sizes: "(min-width: 760px) 260px, calc(100vw - 64px)" })}<strong>${escapeHtml(g.meta.h1 || g.meta.title)}</strong></a><span class="muted small">${escapeHtml(g.meta.description)}</span><span class="muted small"><time datetime="${escapeHtml(when)}">${escapeHtml(longDate(when))}</time></span></li>`;
        }).join("")}</ul></section>`
      : "";
    add(d.path, render({ path: d.path, title: m.title, description: m.description, ogTitle: m.h1 || m.title, ld, robots: m.robots || "index, follow",
      noOrgSchema: m.schema === "home",
      body: `${hero}\n${widget}<article class="card site-article">${d.html}</article>${latest}` }),
      [d.dates?.updated, m.updated, ...homePosts.map((g) => g.modified)].filter(Boolean).sort().at(-1) ?? null);
  }

  // ---- blog: index, tag pages, posts. Tags come from "tags: A, B" in each post.
  // Tag pages are for browsing only: always noindex (links still followed) and left
  // out of the sitemap. They're thin lists (owner decision 2026-11-29, ~120-160 words
  // each); the posts themselves are what should rank.
  const clip160 = (t) => (t.length > 160 ? `${t.slice(0, 157).trimEnd()}...` : t);
  const tagsOf = (g) => String(g.meta.tags || "").split(",").map((t) => t.trim()).filter(Boolean);
  const tagPath = (t) => `/blog/tag/${slugify(t)}`;
  const tagLinks = (g) => {
    const ts = tagsOf(g);
    return ts.length ? `<p class="tags">${ts.map((t) => `<a class="tag-chip" href="${tagPath(t)}">${escapeHtml(t)}</a>`).join(" ")}</p>` : "";
  };
  const coverOf = (g) => `/img/blog/${g.path.split("/").pop()}.png`;
  // The first card's picture is usually the biggest thing on screen: load it straight away.
  const card = (g, i = 1) => `<li class="post-card"><div class="post-thumb">${pic(coverOf(g), ` alt="" width="240" height="126" ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"`, { thumb: true, sizes: "(min-width: 600px) 200px, calc(100vw - 64px)" })}</div><div><a href="${g.path}"><strong>${escapeHtml(g.meta.h1 || g.meta.title)}</strong></a><p class="muted small">${escapeHtml(g.meta.description)}</p>${tagLinks(g)}</div></li>`;
  if (guides.length) {
    const allTags = [...new Set(guides.flatMap(tagsOf))].sort((a, b) => a.localeCompare(b));
    const countOf = (t) => guides.filter((g) => tagsOf(g).includes(t)).length;
    const tagNav = allTags.length ? `<nav class="tag-nav" aria-label="Blog topics">${allTags.map((t) => `<a class="tag-chip" href="${tagPath(t)}">${escapeHtml(t)} <span class="muted">(${countOf(t)})</span></a>`).join(" ")}</nav>` : "";
    add("/blog", render({ path: "/blog", title: `Resume and Job Search Tips (Singapore) | ${config.name}`, description: "Practical, honest advice on resumes and job applications in Singapore: formats, fresh graduate resumes, ATS, and tailoring your resume to each job.",
      ld: [breadcrumbs(origin, [["Home", "/"], ["Blog", "/blog"]])],
      body: `<header class="page-head"><h1>Blog</h1><p class="lead">Practical, honest advice on resumes and job hunting in Singapore.</p>${tagNav}</header>\n<section class="card"><ul class="guide-list">${guides.map(card).join("\n")}</ul></section>` }),
      guides.map((g) => g.modified).sort().at(-1));
    for (const t of allTags) {
      const posts = guides.filter((g) => tagsOf(g).includes(t));
      const path = tagPath(t);
      add(path, render({ path, title: `${t}: Resume Tips and Guides | ${config.name}`.slice(0, 60),
        description: clip160(`Articles about ${t.toLowerCase()} for job seekers in Singapore: ${posts.slice(0, 3).map((g) => g.meta.h1 || g.meta.title).join("; ")}.`),
        robots: "noindex, follow",
        ld: [breadcrumbs(origin, [["Home", "/"], ["Blog", "/blog"], [t, path]])],
        body: `<header class="page-head"><p class="small"><a href="/blog">← Blog</a></p><h1>${escapeHtml(t)}</h1><p class="lead">${posts.length} article${posts.length === 1 ? "" : "s"} about ${escapeHtml(t.toLowerCase())} for job seekers in Singapore.</p>${tagNav}</header>\n<section class="card"><ul class="guide-list">${posts.map(card).join("\n")}</ul></section>` }),
        posts.map((g) => g.modified).sort().at(-1), false);
    }
    for (const g of guides) {
      const m = g.meta;
      const published = g.published, modified = g.modified;
      const cover = coverOf(g);
      const ld = [{ "@context": "https://schema.org", "@type": "Article", headline: m.h1 || m.title, description: m.description, url: origin + g.path,
        datePublished: sgTime(published), dateModified: sgTime(modified), author: { "@type": "Organization", name: config.name, url: `${origin}/` },
        publisher: { "@type": "Organization", "@id": orgId, name: config.name, logo: { "@type": "ImageObject", url: origin + "/icon-512.png" } },
        mainEntityOfPage: origin + g.path, image: origin + cover, ...(tagsOf(g).length ? { keywords: tagsOf(g).join(", ") } : {}) },
        breadcrumbs(origin, [["Home", "/"], ["Blog", "/blog"], [m.h1 || m.title, g.path]])];
      const postQa = qaEntries(g.html);
      if (postQa.length) ld.push(faqPage(postQa));
      add(g.path, render({ path: g.path, title: m.title, description: m.description, ogTitle: m.h1 || m.title, ld, ogType: "article",
        ogImage: cover, ogImageAlt: m.h1 || m.title,
        body: `<header class="page-head"><p class="small"><a href="/blog">← Blog</a></p><h1>${escapeHtml(m.h1 || m.title)}</h1>${m.lead ? `<p class="lead">${escapeHtml(m.lead)}</p>` : ""}<p class="post-meta muted small"><span class="byline">${escapeHtml(config.byline || `By the ${config.name} team`)}</span> · First published <time datetime="${escapeHtml(published)}">${escapeHtml(longDate(published))}</time> · Updated <time datetime="${escapeHtml(modified)}">${escapeHtml(longDate(modified))}</time></p>${howChecked(g.html, m.checked)}${tagLinks(g)}</header>\n<figure class="post-cover">${pic(cover, ` alt="" width="1200" height="630" fetchpriority="high" decoding="async"`, { sizes: "(min-width: 900px) 860px, calc(100vw - 32px)" })}</figure>\n<article class="card site-article">${withPostCta(g.html, m)}</article>` }), modified);
    }
  }

  const notFound = render({ path: "/404", title: `Page not found | ${config.name}`, description: "This page doesn't exist.", robots: "noindex",
    body: `<header class="page-head"><h1>Page not found</h1><p class="lead">That page doesn't exist, or it has moved.</p></header><section class="card"><p><a href="/">Home</a> · <a href="/how-it-works">How it works</a> · <a href="/faq">FAQ</a> · <a href="/app">Open the app</a></p></section>` });

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.filter((p) => p.inSitemap)
    .map((p) => `  <url><loc>${escapeHtml(origin + (p.path === "/" ? "/" : p.path))}</loc>${p.lastmod ? `<lastmod>${escapeHtml(p.lastmod)}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
  // /app isn't blocked here: it carries a noindex tag, which Google has to crawl to see.
  const robots = `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`;
  return { pages, sitemap, robots, notFound };
}
