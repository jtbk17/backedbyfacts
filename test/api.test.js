// End-to-end API tests: the real Worker fetch handler + real schema (SQLite)
// + a scripted fake AI. Covers sessions, per-user isolation, fact-bank
// rules, onboarding flags, interview flags, tailoring, and daily limits.

import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";

const ORIGIN = "http://localhost:8787";
let env, aiReplies, aiCalls;

beforeEach(() => {
  aiReplies = [];
  aiCalls = [];
  env = {
    DB: createD1(),
    DEV_LOGIN: "1",
    TAILOR_DAILY_LIMIT: "30",
    AI_DAILY_LIMIT: "60",
    ASSETS: { fetch: async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }) },
    AI: {
      async run(model, input) {
        aiCalls.push(input);
        if (!aiReplies.length) throw new Error("no scripted AI reply");
        const next = aiReplies.shift();
        if (next instanceof Error) throw next;
        return { response: typeof next === "string" ? next : JSON.stringify(next) };
      },
    },
  };
});

async function call(cookie, method, path, body, headers = {}) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  return { status: res.status, body: data, headers: res.headers };
}

const emailOf = new Map(); // cookie → email, for seedBank
async function login(email) {
  const r = await call(null, "POST", "/api/auth/dev", { email });
  expect(r.status).toBe(200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  emailOf.set(cookie, email);
  return cookie;
}

async function seed(cookie) {
  await seedBank(env.DB, emailOf.get(cookie), {
    profile: { name: "Jane Doe", contact: "jane@example.com" },
    roles: [{ id: "R1", title: "Engineer, Acme", dates: "2021 – Present" }],
    education: [{ text: "BSc CS", dates: "2014 – 2018" }],
    facts: [
      { kind: "R1", text: "Cut checkout latency by 40% using Redis" },
      { kind: "P", text: "Built a CLI with 300 stars" },
    ],
    skills: ["Go", "Redis"],
  });
}

// ---------------------------------------------------------------- auth
describe("sessions", () => {
  it("every data route needs a session", async () => {
    for (const [m, p] of [["GET", "/api/bank"], ["GET", "/api/me"], ["POST", "/api/resumes"], ["PUT", "/api/skills"], ["DELETE", "/api/facts/F1"]]) {
      expect((await call(null, m, p, m === "GET" || m === "DELETE" ? undefined : {})).status).toBe(401);
    }
  });

  it("session cookie is HttpOnly, Secure, SameSite=Lax; raw token is not stored", async () => {
    const r = await call(null, "POST", "/api/auth/dev", { email: "a@x.com" });
    const c = r.headers.get("set-cookie");
    expect(c).toMatch(/HttpOnly/); expect(c).toMatch(/Secure/); expect(c).toMatch(/SameSite=Lax/);
    const token = /rt_session=([0-9a-f]+)/.exec(c)[1];
    expect(env.DB.raw.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(token)).toBeUndefined();
  });

  it("dev login is refused off localhost or when DEV_LOGIN is unset", async () => {
    const prod = await worker.fetch(new Request("https://rt.example.com/api/auth/dev", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://rt.example.com" }, body: JSON.stringify({ email: "a@x.com" }),
    }), env);
    expect(prod.status).toBe(404);
    env.DEV_LOGIN = undefined;
    expect((await call(null, "POST", "/api/auth/dev", { email: "a@x.com" })).status).toBe(404);
  });

  it("Google callback rejects a mismatched state", async () => {
    env.GOOGLE_CLIENT_ID = "cid"; env.GOOGLE_CLIENT_SECRET = "secret";
    const r = await call("rt_oauth_state=aaa", "GET", "/api/auth/callback?state=bbb&code=c");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toMatch(/signin\?error=/);
  });

  it("blocks cross-site POSTs", async () => {
    const c = await login("a@x.com");
    const r = await call(c, "POST", "/api/facts", { text: "x", kind: "G" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });

  it("invite list: only listed emails or domains can sign in", async () => {
    env.ALLOWED_EMAILS = "me@gmail.com, @acme.com";
    expect((await call(null, "POST", "/api/auth/dev", { email: "Me@Gmail.com" })).status).toBe(200);
    expect((await call(null, "POST", "/api/auth/dev", { email: "bob@acme.com" })).status).toBe(200);
    const denied = await call(null, "POST", "/api/auth/dev", { email: "stranger@gmail.com" });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("not_invited");
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM users").get().n).toBe(2);
  });

  it("removing someone from the invite list ends their access", async () => {
    const c = await login("bob@acme.com");
    env.ALLOWED_EMAILS = "me@gmail.com";
    expect((await call(c, "GET", "/api/me")).status).toBe(401);
  });

  it("user cap: new sign-ups refused once full, existing users still get in", async () => {
    env.MAX_USERS = "2";
    await login("a@x.com");
    await login("b@x.com");
    const third = await call(null, "POST", "/api/auth/dev", { email: "c@x.com" });
    expect(third.status).toBe(403);
    expect(third.body.error.code).toBe("app_full");
    expect((await call(null, "POST", "/api/auth/dev", { email: "a@x.com" })).status).toBe(200); // returning user
  });

  it("Google sign-in shows the reason when someone isn't invited", async () => {
    env.GOOGLE_CLIENT_ID = "cid"; env.GOOGLE_CLIENT_SECRET = "secret"; env.ALLOWED_EMAILS = "me@gmail.com";
    const payload = btoa(JSON.stringify({ iss: "https://accounts.google.com", aud: "cid", sub: "123", email: "stranger@gmail.com", email_verified: true, exp: Date.now() / 1000 + 600 }))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const { googleCallback } = await import("../src/auth.js");
    const res = await googleCallback(env,
      new Request(`${ORIGIN}/api/auth/callback?state=s&code=c`, { headers: { cookie: "rt_oauth_state=s" } }),
      new URL(`${ORIGIN}/api/auth/callback?state=s&code=c`),
      async () => new Response(JSON.stringify({ id_token: `x.${payload}.y` })));
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("location"))).toMatch(/invite-only/);
    expect(res.headers.get("set-cookie")).not.toMatch(/rt_session=[0-9a-f]/);
  });

  it("refuses state-changing requests with no Origin / Sec-Fetch-Site (e.g. forged from other sites or scripts)", async () => {
    const c = await login("a@x.com");
    const res = await worker.fetch(new Request(ORIGIN + "/api/facts", {
      method: "POST", headers: { cookie: c, "content-type": "application/json" }, body: JSON.stringify({ text: "x", kind: "G" }),
    }), env);
    expect(res.status).toBe(403);
    const ok = await worker.fetch(new Request(ORIGIN + "/api/skills", {
      method: "PUT", headers: { cookie: c, "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ skills: ["Go"] }),
    }), env);
    expect(ok.status).toBe(200);
  });

  it("security headers on API responses too", async () => {
    const r = await call(null, "GET", "/api/me");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
  });

  it("optional burst rate limiter returns 429 when it says no", async () => {
    const c = await login("a@x.com");
    const keys = [];
    env.API_LIMITER = { limit: async ({ key }) => { keys.push(key); return { success: keys.length < 3 }; } };
    expect((await call(c, "GET", "/api/me")).status).toBe(200);
    expect((await call(c, "GET", "/api/me")).status).toBe(200);
    const third = await call(c, "GET", "/api/me");
    expect(third.status).toBe(429);
    const id = env.DB.raw.prepare("SELECT id FROM users WHERE email = ?").get("a@x.com").id;
    expect(keys[0]).toBe(`u:${id}`);
  });

  it("rejects oversized request bodies before reading them", async () => {
    const c = await login("a@x.com");
    const r = await call(c, "PUT", "/api/skills", { skills: ["x".repeat(150_000)] });
    expect(r.status).toBe(400);
  });

  it("logout ends the session", async () => {
    const c = await login("a@x.com");
    await call(c, "POST", "/api/auth/logout", {});
    expect((await call(c, "GET", "/api/me")).status).toBe(401);
  });

  it("www redirects to the bare domain, keeping path and query", async () => {
    const res = await worker.fetch(new Request("https://www.backedbyfacts.com/privacy?x=1"), env);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://backedbyfacts.com/privacy?x=1");
  });

  it("static pages get security headers", async () => {
    const res = await worker.fetch(new Request(ORIGIN + "/"), env);
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self'/);
  });
});

// ---------------------------------------------------------------- isolation + bank rules
describe("fact bank", () => {
  it("users only ever see and change their own rows", async () => {
    const a = await login("a@x.com"), b = await login("b@x.com");
    await seed(b);
    const before = (await call(b, "GET", "/api/bank")).body;

    expect((await call(a, "GET", "/api/bank")).body.facts).toEqual([]);
    expect((await call(a, "PUT", "/api/facts/F1", { text: "hacked", kind: "G" })).status).toBe(404);
    expect((await call(a, "DELETE", "/api/facts/F1")).status).toBe(404);
    expect((await call(a, "PUT", "/api/roles/R1", { title: "x", dates: "y" })).status).toBe(404);
    expect((await call(a, "DELETE", "/api/roles/R1")).status).toBe(404);

    // A can create their own R1/F1 without touching B's
    await seed(a);
    await call(a, "PUT", "/api/facts/F1", { text: "A's own fact", kind: "R1" });
    expect((await call(b, "GET", "/api/bank")).body).toEqual(before);
  });

  it("blocks deleting a role that still has facts", async () => {
    const c = await login("a@x.com");
    await seed(c);
    const r = await call(c, "DELETE", "/api/roles/R1");
    expect(r.status).toBe(409);
    expect(r.body.error.factCount).toBe(1);
    await call(c, "DELETE", "/api/facts/F1");
    expect((await call(c, "DELETE", "/api/roles/R1")).status).toBe(200);
  });

  it("validates fact kind, length, and required fields", async () => {
    const c = await login("a@x.com");
    await seed(c);
    expect((await call(c, "POST", "/api/facts", { text: "x", kind: "R7" })).body.error.field).toBe("fact.kind");
    expect((await call(c, "POST", "/api/facts", { text: "x".repeat(501), kind: "G" })).body.error.field).toBe("fact.text");
    expect((await call(c, "POST", "/api/roles", { title: "", dates: "2020" })).status).toBe(400);
    expect((await call(c, "POST", "/api/facts", { text: "Mentored 3 interns", kind: "R1" })).body.id).toBe("F3");
  });

  it("the old replace-everything onboarding endpoints are gone", async () => {
    const c = await login("a@x.com");
    await seed(c);
    expect((await call(c, "POST", "/api/onboarding/save", { profile: { name: "New" }, roles: [], education: [], facts: [], skills: [] })).status).toBe(404);
    expect((await call(c, "POST", "/api/onboarding/extract", { resumeText: "x" })).status).toBe(404);
    expect((await call(c, "GET", "/api/bank")).body.profile.name).toBe("Jane Doe");
  });
});

// ---------------------------------------------------------------- AI features
describe("resume import", () => {
  it("saves facts for review and leaves out numbers not in the resume", async () => {
    const c = await login("a@x.com");
    aiReplies.push("Here you go:\n```json\n" + JSON.stringify({
      profile: { name: "Jane", contact: "jane@x.com" },
      roles: [{ title: "Engineer, Acme", dates: "2021 – Present" }],
      education: [{ text: "BSc", dates: "2018" }],
      facts: [
        { role: 1, kind: null, text: "Cut latency by 40%" },
        { role: null, kind: "P", text: "CLI used by 5,000 developers" },
      ],
      skills: ["Go", "Go", "Redis"],
    }) + "\n```");
    const r = await call(c, "POST", "/api/import", { text: "Jane. Engineer at Acme 2021 – Present. Cut latency by 40%. Built a CLI. BSc 2018. Go, Redis." });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: "resume_import", added: 1, skipped: 0, reviewCount: 1 });
    expect(r.body.leftOut).toEqual([{ what: "fact", text: "CLI used by 5,000 developers", reason: "number_not_in_source" }]);
    const bank = (await call(c, "GET", "/api/bank")).body;
    expect(bank.facts).toEqual([expect.objectContaining({ id: "F1", kind: "R1", text: "Cut latency by 40%", confidence: "needs_review", source: "resume_import", version: 1 })]);
    expect(bank.roles).toEqual([expect.objectContaining({ id: "R1", title: "Engineer, Acme", job_title: "Engineer", org: "Acme", dates: "2021 – Present", start_date: "2021", end_date: null })]);
    expect(bank.skills).toEqual(["Go", "Redis"]);
  });

  it("retries bad JSON, then fails cleanly after 3 attempts", async () => {
    const c = await login("a@x.com");
    aiReplies.push("not json", "{\"oops\": true}", "still not json");
    const r = await call(c, "POST", "/api/import", { text: "resume" });
    expect(r.status).toBe(502);
    expect(aiCalls).toHaveLength(3);
    expect(Object.keys(r.body)).toEqual(["error"]);
  });

  it("rejects an over-long resume without calling the AI", async () => {
    const c = await login("a@x.com");
    expect((await call(c, "POST", "/api/import", { text: "x".repeat(30001) })).status).toBe(400);
    expect(aiCalls).toHaveLength(0);
  });
});

describe("mini interview", () => {
  it("returns 2–4 questions with formats", async () => {
    const c = await login("a@x.com");
    aiReplies.push({ questions: [
      { q: "What was load time before and after?", format: "X s → Y s" },
      { q: "Which tools?", format: "Tool A, Tool B" },
      { q: "a", format: "b" }, { q: "c", format: "d" }, { q: "too many", format: "e" },
    ] });
    const r = await call(c, "POST", "/api/interview/questions", { note: "made the page faster" });
    expect(r.body.questions).toHaveLength(4);
    expect(r.body.questions[0]).toEqual({ q: "What was load time before and after?", format: "X s → Y s" });
  });

  it("flags numbers the user never typed", async () => {
    const c = await login("a@x.com");
    aiReplies.push({ fact: "Cut page load from 4s to 1s for 10,000 users" });
    const r = await call(c, "POST", "/api/interview/fact", {
      note: "made the page faster",
      answers: [{ q: "Before/after?", a: "4s to 1s" }, { q: "How many users?", a: "" }],
    });
    expect(r.body).toEqual({ fact: "Cut page load from 4s to 1s for 10,000 users", flags: ["10000"] });
  });
});

// The AI is called twice per tailored resume: read the job, then write.
const PARSED = { title: "Backend Engineer", company: "", seniority: "unknown", must_have_skills: [], nice_to_have_skills: [], responsibilities: [], keywords: [] };
const tailorReplies = (out) => aiReplies.push(PARSED, { summary: [], roles: [], projects: [], certifications: [], skills: [], coverage: [], ...out });

describe("tailor", () => {
  it("checks every line, uses stored identity, flags instead of rewriting, and saves the result", async () => {
    const c = await login("a@x.com");
    await seed(c);
    tailorReplies({
      summary: [{ text: "Engineer who cut latency 40% with Redis", kind: "claim", facts: ["F1"] }],
      roles: [{ role: "R1", bullets: [
        { text: "Cut checkout latency by 75% using Redis and Kubernetes", kind: "claim", facts: ["F1"] },
        { text: "Managed 12 engineers", kind: "claim", facts: [] },
      ] }],
      projects: [{ text: "CLI with 300 stars", kind: "claim", facts: ["F2"] }],
      certifications: [{ text: "CKA certified", kind: "claim", facts: ["F1"] }],
      skills: [{ group: "Backend", items: ["Go", "Kubernetes", "Redis"] }],
    });
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "Backend role needing caching and Kubernetes" });
    expect(r.status).toBe(200);
    const b = r.body;
    expect(b.header.name).toBe("Jane Doe");
    expect(b.roles[0]).toMatchObject({ id: "R1", title: "Engineer, Acme", dates: "2021 – Present" });
    expect(b.lines.map((l) => [l.section, l.status, l.flag_reason])).toEqual([
      ["summary", "valid", null],
      ["role:R1", "flagged", "number not in source"], // 75% isn't in the fact: shown, not rewritten
      ["role:R1", "flagged", "no source"],
      ["projects", "valid", null],
      ["certifications", "flagged", "mixed context"],  // a job fact under certifications
    ]);
    expect(b.lines[1].text).toBe("Cut checkout latency by 75% using Redis and Kubernetes");
    expect(b.resume.skills).toEqual([{ group: "Backend", items: ["Go", "Redis"] }]);
    expect(b.resume.match_detail.removed_skills).toEqual(["Kubernetes"]);
    // the AI saw the user's facts as data
    expect(aiCalls[1].messages[1].content).toContain("F1 [R1 · Engineer at Acme · 2021 – Present]: Cut checkout latency by 40% using Redis");
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM resume_lines").get().n).toBe(5);
  });

  it("enforces the per-user daily tailor limit", async () => {
    env.TAILOR_DAILY_LIMIT = "2";
    const c = await login("a@x.com");
    await seed(c);
    for (let i = 0; i < 2; i++) {
      tailorReplies({});
      expect((await call(c, "POST", "/api/resumes", { jobDescription: "jd" })).status).toBe(200);
    }
    const third = await call(c, "POST", "/api/resumes", { jobDescription: "jd" });
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("daily_limit");
    expect(aiCalls).toHaveLength(4);
    // another user is unaffected
    const d = await login("d@x.com");
    await seed(d);
    tailorReplies({});
    expect((await call(d, "POST", "/api/resumes", { jobDescription: "jd" })).status).toBe(200);
  });

  it("reports the shared free AI allowance running out", async () => {
    const c = await login("a@x.com");
    await seed(c);
    aiReplies.push(new Error("AiError: 4006: you have used up your daily free allocation of 10,000 neurons"));
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "jd" });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("ai_busy_today");
    // a failed AI call doesn't use up the user's daily tailors
    expect((await call(c, "GET", "/api/me")).body.usage.tailor.used).toBe(0);
  });

  it("refunds the daily count when the AI returns unusable output", async () => {
    const c = await login("a@x.com");
    await seed(c);
    aiReplies.push(PARSED, "junk", "junk", "junk");
    expect((await call(c, "POST", "/api/resumes", { jobDescription: "jd" })).status).toBe(502);
    expect((await call(c, "GET", "/api/me")).body.usage.tailor.used).toBe(0);
  });

  it("needs facts before tailoring", async () => {
    const c = await login("a@x.com");
    expect((await call(c, "POST", "/api/resumes", { jobDescription: "jd" })).status).toBe(400);
  });

  it("the old /api/tailor route is gone", async () => {
    const c = await login("a@x.com");
    expect((await call(c, "POST", "/api/tailor", { jobDescription: "jd" })).status).toBe(404);
  });
});

describe("GET /api/session (the app's start-up check)", () => {
  it("signed out: 200 with signedIn false (no 401 in the console); signed in: the same data as /api/me", async () => {
    const out = await call(null, "GET", "/api/session");
    expect([out.status, out.body]).toEqual([200, { signedIn: false }]);
    const c = await login("a@x.com");
    const me = (await call(c, "GET", "/api/me")).body;
    const s = (await call(c, "GET", "/api/session")).body;
    expect(s.email).toBe("a@x.com");
    expect(Object.keys(s).sort()).toEqual(Object.keys(me).sort());
  });
});
