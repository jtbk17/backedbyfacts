// End-to-end test server: the real Worker (src/index.js) on a local Node HTTP
// server, with an in-memory D1 (node:sqlite), the built frontend from dist/,
// and a fake AI. Nothing reaches Cloudflare, Anthropic or Resend, and there is
// no "mock" mode in the production code: the fakes live only here.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../../src/index.js";
import { createD1 } from "../d1-shim.js";
import { clearConfigCache } from "../../src/config.js";

const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
  ".csv": "text/csv", ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xml": "application/xml", ".txt": "text/plain", ".woff2": "font/woff2", ".map": "application/json",
};

/** Static assets the way Cloudflare serves them with html_handling = "none": exact files only, else 404. */
const assets = {
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    for (const p of [path]) {
      const file = normalize(join(DIST, p));
      if (!file.startsWith(normalize(DIST).replace(/[\\/]$/, "") + sep)) continue; // no path traversal
      try {
        const body = await readFile(file);
        return new Response(body, { status: 200, headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } });
      } catch { /* try next */ }
    }
    return new Response("Not found", { status: 404 });
  },
};

export const FAKE_QUESTIONS = { questions: [{ q: "What changed before and after?", format: "X → Y" }, { q: "Which tools did you use?", format: "A, B" }] };

/**
 * Start the server on a free localhost port.
 * Returns { url, env, aiCalls, ai, close }; set ai.reply = (model, input) => object. Tests may change env.AI behaviour or
 * read env.DB.raw directly.
 */
export async function startServer() {
  clearConfigCache();
  const aiCalls = [];
  // Tests set ai.reply to choose what the fake AI answers (default: interview questions).
  const ai = { reply: () => FAKE_QUESTIONS };
  const env = {
    DB: createD1(),
    DEV_LOGIN: "1",
    AI_RETRY_BACKOFF_MS: "0",
    AI_PROVIDER: "workers-ai",
    ADMIN_EMAILS: "boss@example.com",
    ASSETS: assets,
    AI: { run: async (model, input) => { aiCalls.push({ model, input }); return { response: JSON.stringify(await ai.reply(model, input)), usage: { prompt_tokens: 500, completion_tokens: 100 } }; } },
  };
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const url = `http://${req.headers.host}${req.url}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      headers.set("cf-connecting-ip", "127.0.0.1");
      const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
      const response = await worker.fetch(new Request(url, { method: req.method, headers, body }), env, { waitUntil: () => {} });
      const out = {};
      response.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) out["set-cookie"] = cookies;
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(err && err.stack || err));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    url: `http://localhost:${port}`, // "localhost" so dev sign-in is allowed and Secure cookies work
    env, aiCalls, ai,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
