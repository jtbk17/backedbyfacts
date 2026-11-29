// One-off: render public/og.png (1200×630 link preview) with the installed
// Chrome/Edge. Re-run after changing the text: node scripts/make-og.mjs
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const logo = readFileSync("public/favicon.svg", "utf8");
const html = `<!doctype html><html><body style="margin:0">
<div style="width:1200px;height:630px;box-sizing:border-box;padding:80px 90px;display:flex;flex-direction:column;justify-content:space-between;
  background:linear-gradient(135deg,#f5f8ff 0%,#ffffff 55%,#e9f1ff 100%);font-family:Segoe UI,Arial,sans-serif;color:#18202b">
  <div style="display:flex;align-items:center;gap:22px;font-size:40px;font-weight:800">
    <div style="width:72px;height:72px">${logo.replace("<svg", '<svg width="72" height="72"')}</div>Backed by Facts</div>
  <div style="font-size:66px;font-weight:800;line-height:1.1;letter-spacing:-1px">Tailor your resume to any job.<br><span style="color:#2357d9">Every line backed by facts.</span></div>
  <div style="font-size:30px;color:#5d6b7b">Nothing invented &nbsp;·&nbsp; Free &nbsp;·&nbsp; Made for job seekers in Singapore</div>
</div></body></html>`;

let browser;
for (const channel of ["chrome", "msedge"]) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch { /* next */ } }
if (!browser) throw new Error("No Chrome or Edge found");
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: "public/og.png" });
await browser.close();
console.log("wrote public/og.png");
