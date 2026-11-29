// Render a 1200×630 cover image for every blog post into public/img/blog/<slug>.png,
// from the post's own front matter (h1 or title; the first tag picks the colour). Used on the post page,
// as its thumbnail on /blog, and as its link-preview image.
// Run after adding or renaming a post:  node scripts/make-covers.mjs
// Only posts without a cover are drawn; add --all to redraw every cover (e.g. after a design change).
// Nothing here reaches the internet: the page is built in memory and screenshotted.
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { frontMatter, escapeHtml } from "./site-build.mjs";

// One colour per main topic (the post's first tag), so the blog page is easy to scan.
const ACCENTS = {
  "Resume writing": ["#2357d9", "#e9f1ff"],
  "Resume format": ["#0f766e", "#e3f5f2"],
  "Job applications": ["#7c3aed", "#f1ebff"],
  "ATS": ["#b45309", "#fff3e0"],
  "Fresh graduates": ["#be185d", "#fde8f1"],
  "Career change": ["#15803d", "#e6f6ea"],
};
const FALLBACK = ["#2357d9", "#e9f1ff"];

const logo = readFileSync("public/favicon.svg", "utf8").replace("<svg", '<svg width="56" height="56"');

// A simple drawn resume sheet: lines, not words, so nothing on it can be misread as advice.
const sheet = (accent) => `
<div style="width:330px;height:430px;background:#fff;border-radius:14px;box-shadow:0 24px 60px rgba(24,32,43,.18);padding:34px 30px;box-sizing:border-box;transform:rotate(3deg)">
  <div style="height:20px;width:62%;background:#18202b;border-radius:5px"></div>
  <div style="height:10px;width:80%;background:#c4ccd6;border-radius:5px;margin-top:12px"></div>
  ${["Experience", "Education", "Skills"].map((_, i) => `
  <div style="height:12px;width:40%;background:${accent};border-radius:5px;margin-top:${i ? 26 : 32}px"></div>
  ${Array.from({ length: i === 0 ? 4 : 2 }, (_, j) => `<div style="display:flex;gap:10px;align-items:center;margin-top:12px">
    <div style="width:16px;height:16px;border-radius:50%;background:${accent};opacity:.85;flex:none"></div>
    <div style="height:9px;width:${[88, 74, 82, 66][j]}%;background:#dce1e7;border-radius:5px"></div></div>`).join("")}`).join("")}
</div>`;

const cover = ({ heading, tags }) => {
  const [accent, tint] = ACCENTS[tags[0]] || FALLBACK;
  const size = heading.length > 48 ? 56 : heading.length > 34 ? 64 : 72;
  return `<!doctype html><html><body style="margin:0">
<div style="width:1200px;height:630px;box-sizing:border-box;padding:70px 80px;display:flex;gap:40px;align-items:center;
  background:linear-gradient(135deg,${tint} 0%,#ffffff 60%,${tint} 100%);font-family:Segoe UI,Arial,sans-serif;color:#18202b;overflow:hidden">
  <div style="flex:1;display:flex;flex-direction:column;justify-content:space-between;height:100%">
    <div style="display:flex;align-items:center;gap:16px;font-size:30px;font-weight:800">${logo}Backed by Facts</div>
    <div>
      <div style="width:90px;height:8px;border-radius:4px;background:${accent};margin-bottom:26px"></div>
      <div style="font-size:${size}px;font-weight:800;line-height:1.1;letter-spacing:-1px">${escapeHtml(heading)}</div>
    </div>
    <div style="font-size:26px;color:#5d6b7b">Resume tips for job seekers in Singapore</div>
  </div>
  <div style="flex:none">${sheet(accent)}</div>
</div></body></html>`;
};

let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
if (!browser) throw new Error("No Chrome or Edge found");
mkdirSync("public/img/blog", { recursive: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const file of readdirSync("content/blog").filter((f) => f.endsWith(".md") && !f.startsWith("_"))) {
  const { meta } = frontMatter(readFileSync(`content/blog/${file}`, "utf8"));
  const tags = String(meta.tags || "").split(",").map((t) => t.trim()).filter(Boolean);
  const heading = meta.h1 || meta.title;
  const slug = (meta.path || `/blog/${file.replace(/\.md$/, "")}`).split("/").pop();
  if (!process.argv.includes("--all") && existsSync(`public/img/blog/${slug}.png`)) continue;
  await page.setContent(cover({ heading: heading.charAt(0).toUpperCase() + heading.slice(1), tags }));
  await page.screenshot({ path: `public/img/blog/${slug}.png` });
  console.log(`wrote public/img/blog/${slug}.png`);
}
await browser.close();
