// Build the public website into dist/: bundle + minify the JavaScript and
// CSS (no source maps), copy static files. Runs automatically before
// `wrangler dev` and `wrangler deploy` (see [build] in wrangler.toml).
//
// Why: browsers must download a website's code to run it, so it can never be
// truly hidden. Minifying makes it unreadable and strips comments, and the
// valuable parts (AI prompts, validation, database) live only in the Worker,
// which is never sent to browsers.

import { build } from "esbuild";
import { rmSync, mkdirSync, cpSync, readFileSync, writeFileSync } from "node:fs";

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

for (const f of ["favicon.svg", "resume-template.csv"]) cpSync(`public/${f}`, `dist/${f}`);
// Third-party libraries (docx export, PDF.js) are copied as-is.
cpSync("public/vendor", "dist/vendor", { recursive: true });
// HTML: strip comments and indentation.
for (const page of ["index.html", "privacy.html"]) {
  const html = readFileSync(`public/${page}`, "utf8").replace(/<!--[\s\S]*?-->/g, "").replace(/\n\s*/g, "\n");
  writeFileSync(`dist/${page}`, html);
}
console.log("built dist/");
