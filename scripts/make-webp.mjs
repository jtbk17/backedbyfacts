// Make WebP copies of the site's PNG images (much smaller, same look), using the
// installed Chrome. PNGs stay for link previews and as a fallback.
//   public/img/**/x.png      → x.webp        (same size)
//   public/img/**/x.png      → x-480.webp, x-960.webp (smaller copies when the image is wider;
//                              the page lets each browser pick the size that fits its screen)
// Run after making or changing images:  node scripts/make-webp.mjs
// Only missing or out-of-date WebPs are made; add --all to redo every one.
import { chromium } from "playwright-core";
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const QUALITY = 0.82;
const all = process.argv.includes("--all");
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const pngs = walk("public/img").filter((f) => f.endsWith(".png"));
const stale = (src, out) => all || !existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs;

let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
if (!browser) throw new Error("No Chrome or Edge found");
const page = await browser.newPage();
await page.setContent("<html><body></body></html>");

const convert = (png, width) => page.evaluate(async ({ b64, width, q }) => {
  const img = new Image();
  img.src = `data:image/png;base64,${b64}`;
  await img.decode();
  const w = width || img.naturalWidth, hgt = Math.round((img.naturalHeight * w) / img.naturalWidth);
  const c = document.createElement("canvas");
  c.width = w; c.height = hgt;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, hgt);
  return c.toDataURL("image/webp", q).split(",")[1];
}, { b64: readFileSync(png).toString("base64"), width, q: QUALITY });

let made = 0;
for (const png of pngs) {
  const natural = readFileSync(png).readUInt32BE(16); // PNG header: image width
  const jobs = [[png.replace(/\.png$/, ".webp"), null]];
  for (const w of [480, 960]) if (natural > w * 1.15) jobs.push([png.replace(/\.png$/, `-${w}.webp`), w]);
  for (const [out, width] of jobs) {
    if (!stale(png, out)) continue;
    writeFileSync(out, Buffer.from(await convert(png, width), "base64"));
    made++;
    console.log(`${out}  ${Math.round(statSync(png).size / 1024)} KB → ${Math.round(statSync(out).size / 1024)} KB`);
  }
}
await browser.close();
console.log(made ? `made ${made} WebP file(s)` : "all WebP files up to date");
