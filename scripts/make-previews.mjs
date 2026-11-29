// Render page 1 of each downloadable template PDF to public/img/templates/<name>.png,
// so the templates pages show exactly what the download looks like.
// Run after `node scripts/make-template.mjs` and `node scripts/build.mjs`:
//   node scripts/make-previews.mjs
// Uses our own copy of PDF.js from dist/vendor; nothing reaches the internet.
import { chromium } from "playwright-core";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { startServer } from "../test/e2e/server.mjs";

let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
if (!browser) throw new Error("No Chrome or Edge found");
mkdirSync("public/img/templates", { recursive: true });
const srv = await startServer();
const page = await browser.newPage();
await page.goto(srv.url + "/404"); // any same-origin page, so the PDF and PDF.js load from our server

for (const file of readdirSync("public/downloads").filter((f) => f.endsWith(".pdf"))) {
  const name = file.replace(/\.pdf$/, "");
  // Page 1 at 760px wide, so it stays sharp at the 520px it is shown at.
  const b64 = await page.evaluate(async (url) => {
    const lib = await import("/vendor/pdfjs/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
    const doc = await lib.getDocument({ url, cMapUrl: "/vendor/pdfjs/cmaps/", cMapPacked: true }).promise;
    const p = await doc.getPage(1);
    const base = p.getViewport({ scale: 1 });
    const vp = p.getViewport({ scale: 760 / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: ctx, viewport: vp }).promise;
    // The templates fill only part of the page: crop the empty bottom, keeping a margin
    // equal to the top one so it still looks like a page.
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const blank = (y) => { for (let x = 0; x < canvas.width; x++) { const i = (y * canvas.width + x) * 4; if (px[i] < 245 || px[i + 1] < 245 || px[i + 2] < 245) return false; } return true; };
    let top = 0; while (top < canvas.height && blank(top)) top++;
    let bottom = canvas.height - 1; while (bottom > top && blank(bottom)) bottom--;
    const h = Math.min(canvas.height, bottom + top);
    const out = document.createElement("canvas");
    out.width = canvas.width; out.height = h;
    out.getContext("2d").drawImage(canvas, 0, 0);
    return out.toDataURL("image/png").split(",")[1];
  }, `/downloads/${file}`);
  writeFileSync(`public/img/templates/${name}.png`, Buffer.from(b64, "base64"));
  console.log(`wrote public/img/templates/${name}.png`);
}
await browser.close();
await srv.close?.();
process.exit(0);
