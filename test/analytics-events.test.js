// GA4 app events through the real routes (owner brief 2026-12-03): what each
// action sends, with which parameters, and resume_started exactly once per person.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { clearConfigCache } from "../src/config.js";

const ORIGIN = "http://localhost:8787";
const GA = "_ga=GA1.1.111.222; _ga_TEST123=GS2.1.s1700000456$o3$g1$t1700000500$j0$l0$h0";
let env, aiReplies, sent;

beforeEach(() => {
  clearConfigCache();
  aiReplies = [];
  sent = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0", GA_MEASUREMENT_ID: "G-TEST123", GA_API_SECRET: "s3cret",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { async run() { if (!aiReplies.length) throw new Error("no scripted AI reply"); return { response: JSON.stringify(aiReplies.shift()) }; } },
  };
  // Capture what would go to Google; nothing leaves the machine.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).includes("google-analytics.com")) sent.push(JSON.parse(init.body).events[0]);
    return new Response(null, { status: 204 });
  });
});
afterEach(() => vi.restoreAllMocks());

const settle = () => new Promise((r) => setTimeout(r, 10));
async function call(cookie, method, path, body) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), cookie: [cookie, GA].filter(Boolean).join("; "), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env, { waitUntil: () => {} });
  const txt = await res.text();
  await settle();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email) => (await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
  method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }),
}), env, { waitUntil: () => {} })).headers.get("set-cookie").split(";")[0];
const names = () => sent.map((e) => e.name);
const startedRows = () => env.DB.raw.prepare("SELECT properties FROM events WHERE name = 'resume_started'").all().map((r) => JSON.parse(r.properties));

describe("resume_started: exactly once per person, on whichever comes first", () => {
  it("first fact added by hand → scratch; later facts and imports don't fire it again", async () => {
    const jane = await login("jane@example.com");
    await call(jane, "POST", "/api/facts", { kind: "G", text: "Led a team of 4 volunteers", source: "manual" });
    await call(jane, "POST", "/api/facts", { kind: "G", text: "Ran 3 workshops", source: "interview" });
    await call(jane, "POST", "/api/import/csv", { roles: [], education: [], facts: [{ kind: "G", text: "Wrote a guide" }], skills: [] });
    expect(startedRows()).toEqual([{ source: "scratch" }]);
    expect(sent.filter((e) => e.name === "resume_started")).toEqual([{ name: "resume_started", params: { source: "scratch", engagement_time_msec: 1, session_id: "1700000456" } }]);
  });

  it("an import first → upload (CSV template counts as upload); then hand-added facts don't fire it", async () => {
    const sam = await login("sam@example.com");
    await call(sam, "POST", "/api/import/csv", { roles: [], education: [], facts: [{ kind: "G", text: "Wrote a guide" }], skills: [] });
    await call(sam, "POST", "/api/facts", { kind: "G", text: "Ran 3 workshops", source: "manual" });
    expect(startedRows()).toEqual([{ source: "upload" }]);
  });

  it("a fact added from the gap finder isn't a start", async () => {
    const kim = await login("kim@example.com");
    await call(kim, "POST", "/api/facts", { kind: "G", text: "Used HubSpot for 2 campaigns", source: "gap_prompt" });
    expect(startedRows()).toEqual([]);
  });
});

describe("tailoring, job ads, downloads and screens", () => {
  it("jd_added (paste / url), tailor_started, tailor_completed with duration and score bucket, resume_downloaded with format", async () => {
    const jane = await login("jane@example.com");
    await seedBank(env.DB, "jane@example.com", { profile: { name: "Jane" }, roles: [{ id: "R1", title: "Analyst", org: "Acme", dates: "2022 – Present" }],
      facts: [{ kind: "R1", text: "Wrote SQL to clean 2 years of sales data", skills: ["SQL"] }], skills: ["SQL"] });
    const PARSED = { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] };
    const OUT = { summary: [], roles: [{ role: "R1", bullets: [{ text: "Wrote SQL to clean 2 years of sales data", kind: "claim", facts: ["F1"] }] }], projects: [], certifications: [], skills: [], coverage: [] };
    aiReplies.push(PARSED, OUT);
    const v = (await call(jane, "POST", "/api/resumes", { jobDescription: "Data Analyst at Kopi Co. SQL needed.", jd_source: "url" })).body;
    await call(jane, "POST", `/api/resumes/${v.resume.id}/export`, { format: "docx" });
    expect(names()).toEqual(["tailor_started", "jd_added", "tailor_completed", "resume_downloaded"]);
    const by = Object.fromEntries(sent.map((e) => [e.name, e.params]));
    expect(by.jd_added.jd_source).toBe("url");
    expect(by.tailor_completed.match_score_bucket).toBe("70-100");
    expect(Number.isInteger(by.tailor_completed.duration_ms)).toBe(true);
    expect(by.resume_downloaded.format).toBe("docx");
    expect(JSON.stringify(sent)).not.toMatch(/Kopi|SQL|Jane|Acme|jane@/);
  });

  it("a hand-added tracker job with its job ad is jd_added (paste); without one it isn't", async () => {
    const jane = await login("jane@example.com");
    await call(jane, "POST", "/api/applications", { title: "Analyst", company: "Beta", jobDescription: "Analyst role. Excel needed." });
    await call(jane, "POST", "/api/applications", { title: "Clerk", company: "Gamma" });
    expect(sent.filter((e) => e.name === "jd_added").map((e) => e.params.jd_source)).toEqual(["paste"]);
  });

  it("POST /api/pv sends a page_view for a known app screen, even signed out; nothing for anything else", async () => {
    await call(null, "POST", "/api/pv", { route: "signin" });
    await call(null, "POST", "/api/pv", { route: "resume/abc-123" });
    await call(null, "POST", "/api/pv", { route: "<script>" });
    expect(sent).toEqual([{ name: "page_view", params: { page_location: "http://localhost:8787/app#/signin", page_title: "/app#/signin", engagement_time_msec: 1, session_id: "1700000456" } }]);
  });

  it("GA_DEBUG_LOG logs each event's name and params (no personal data)", async () => {
    env.GA_DEBUG_LOG = "1";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await call(null, "POST", "/api/pv", { route: "tracker" });
    expect(log).toHaveBeenCalledWith("[ga4]", "page_view", JSON.stringify({ page_location: "http://localhost:8787/app#/tracker", page_title: "/app#/tracker", engagement_time_msec: 1, session_id: "1700000456" }));
  });
});
