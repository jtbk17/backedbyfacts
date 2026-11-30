// Build the public website into dist/: bundle + minify the JavaScript and
// CSS (no source maps), copy static files. Runs automatically before
// `wrangler dev` and `wrangler deploy` (see [build] in wrangler.toml).
//
// Why: browsers must download a website's code to run it, so it can never be
// truly hidden. Minifying makes it unreadable and strips comments, and the
// valuable parts (AI prompts, validation, database) live only in the Worker,
// which is never sent to browsers.

import { build } from "esbuild";
import { rmSync, mkdirSync, cpSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { buildSite } from "./site-build.mjs";

const year = new Date().getFullYear();
const banner = `/*! Backed by Facts © ${year}. All rights reserved. Unauthorized copying or redistribution is prohibited. */`;

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/vendor", { recursive: true });

await build({
  entryPoints: ["public/app.js"],
  bundle: true,          // app.js + lib.js + shared/numbers.js → one file
  minify: true,
  format: "esm",
  target: "es2020",
  sourcemap: false,
  legalComments: "none",
  banner: { js: banner },
  outfile: "dist/app.js",
  logLevel: "warning",
});

await build({
  entryPoints: ["public/styles.css"],
  minify: true,
  banner: { css: banner },
  outfile: "dist/styles.css",
  logLevel: "warning",
});

// Free ATS resume checker (runs only on /ats-resume-checker, entirely in the browser).
await build({
  entryPoints: ["public/checker.js"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  legalComments: "none",
  banner: { js: banner },
  outfile: "dist/checker.js",
  logLevel: "warning",
});

// Public website script (consent banner + GA4); never used by the app.
await build({
  entryPoints: ["public/site.js"],
  minify: true,
  target: "es2017",
  legalComments: "none",
  banner: { js: banner },
  outfile: "dist/site.js",
  logLevel: "warning",
});

for (const f of ["favicon.svg", "resume-template.csv", "og.png", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]) if (existsSync(`public/${f}`)) cpSync(`public/${f}`, `dist/${f}`);
if (existsSync("public/img")) cpSync("public/img", "dist/img", { recursive: true });
if (existsSync("public/downloads")) cpSync("public/downloads", "dist/downloads", { recursive: true });
// Third-party libraries (docx export, PDF.js, pdf-lib) are copied as-is.
cpSync("public/vendor", "dist/vendor", { recursive: true });

// The app lives at /app (not indexed by search engines).
const appHtml = readFileSync("public/index.html", "utf8")
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="robots" content="noindex, nofollow">')
  .replace(/\n\s*/g, "\n");
mkdirSync("dist/app", { recursive: true });
writeFileSync("dist/app/index.html", appHtml);

// Public website: Markdown in content/ → pages, sitemap, robots, 404.
const files = [];
for (const dir of ["pages", "blog"]) {
  if (!existsSync(`content/${dir}`)) continue;
  for (const name of readdirSync(`content/${dir}`)) if (name.endsWith(".md")) files.push({ name: `${dir}/${name}`, text: readFileSync(`content/${dir}/${name}`, "utf8") });
}
// Widths of the WebP images (for each page's srcset): "-480" / "-960" in the name, else the PNG's width.
const images = new Map();
const walkImg = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkImg(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
for (const f of existsSync("public/img") ? walkImg("public/img") : []) {
  if (!f.endsWith(".webp")) continue;
  const sized = /-(480|960)\.webp$/.exec(f);
  const png = f.replace(/\.webp$/, ".png");
  const width = sized ? Number(sized[1]) : existsSync(png) ? readFileSync(png).readUInt32BE(16) : null;
  if (width) images.set(f.slice("public".length), width);
}
const site = buildSite({
  images,
  files,
  layout: readFileSync("templates/layout.html", "utf8"),
  config: JSON.parse(readFileSync("site.config.json", "utf8")),
  today: new Date().toISOString().slice(0, 10),
});
for (const p of site.pages) {
  mkdirSync(dirname(`dist/${p.file}`), { recursive: true });
  writeFileSync(`dist/${p.file}`, p.html);
}
writeFileSync("dist/404.html", site.notFound);
writeFileSync("dist/sitemap.xml", site.sitemap);
writeFileSync("dist/robots.txt", site.robots);
console.log(`built dist/ (${site.pages.length} public pages + app)`);
