// Phase 3: job tracker and outcome capture (fake AI, fake Resend, fixed clock).
// AT-3.1 [U], 3.2 [U], 3.3, 3.4, 3.5 [U], 3.6, 3.7 [U], 3.8, 3.9, 3.10, X.1–X.3.

import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { clearConfigCache } from "../src/config.js";
import { stats } from "../src/applications.js";
import { runOutcomePrompts, MAX_EMAILS_PER_RUN } from "../src/outcomes.js";

const ORIGIN = "http://localhost:8787";
const DAY = 864e5;
let env, aiReplies, emails;

beforeEach(() => {
  clearConfigCache();
  aiReplies = []; emails = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0", SITE_ORIGIN: "https://backedbyfacts.com",
    RESEND_API_KEY: "re_test", MAIL_FROM: "Backed by Facts <noreply@backedbyfacts.com>",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { async run() { if (!aiReplies.length) throw new Error("no scripted AI reply"); return { response: JSON.stringify(aiReplies.shift()) }; } },
  };
});

async function call(cookie, method, path, body, extra = {}) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email) => (await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
  method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }),
}), env)).headers.get("set-cookie").split(";")[0];
const rows = (sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const events = (name) => rows("SELECT properties FROM events WHERE name = ?", name).map((r) => JSON.parse(r.properties));
const fakeResend = () => async (url, init) => { emails.push({ url, ...JSON.parse(init.body) }); return new Response("{}", { status: 200 }); };

const PARSED = { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] };
const OUTPUT = { summary: [], roles: [{ role: "R1", bullets: [{ text: "Built 6 dashboards for 30 managers", kind: "claim", facts: ["F1"] }] }], projects: [], certifications: [], skills: [], coverage: [] };
async function seedJane() {
  await seedBank(env.DB, "jane@example.com", {
    profile: { name: "Jane" }, roles: [{ id: "R1", title: "Analyst", org: "Acme", dates: "2022 – Present" }],
    facts: [{ kind: "R1", text: "Built 6 dashboards for 30 managers" }],
  });
}
async function tailorAndDownload(cookie, extra = {}) {
  aiReplies.push(PARSED, OUTPUT);
  const v = (await call(cookie, "POST", "/api/resumes", { jobDescription: "Data Analyst at Kopi Co. SQL needed.", ...extra })).body;
  expect((await call(cookie, "POST", `/api/resumes/${v.resume.id}/export`, { format: "pdf" })).status).toBe(200);
  return v;
}
const board = async (c) => (await call(c, "GET", "/api/applications")).body;
const backdate = (id, days) => env.DB.raw.prepare("UPDATE applications SET applied_at = ? WHERE id = ?").run(new Date(Date.now() - days * DAY).toISOString(), id);

describe("AT-3.1 downloading a resume puts the job on the tracker, once", () => {
  it("first download creates a saved card; downloading again updates resume_id, no duplicate", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const v = await tailorAndDownload(jane);
    let b = await board(jane);
    expect(b.applications).toHaveLength(1);
    expect(b.applications[0]).toMatchObject({ status: "saved", title: "Data Analyst", company: "Kopi Co", resume_id: v.resume.id, source: "export", match_score: v.resume.match_score });
    // Regenerate for the same posting, then download the new resume
    aiReplies.push(OUTPUT);
    const v2 = (await call(jane, "POST", `/api/resumes/${v.resume.id}/regenerate`, {})).body;
    await call(jane, "POST", `/api/resumes/${v2.resume.id}/export`, { format: "docx" });
    await call(jane, "POST", `/api/resumes/${v2.resume.id}/export`, { format: "pdf" });
    b = await board(jane);
    expect(b.applications).toHaveLength(1);
    expect(b.applications[0].resume_id).toBe(v2.resume.id);
    expect(rows("SELECT COUNT(*) n FROM applications")[0].n).toBe(1);
  });

  it("the database itself refuses a second application for the same job", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    await tailorAndDownload(jane);
    const [a] = rows("SELECT user_id, job_posting_id FROM applications");
    expect(() => env.DB.raw.prepare("INSERT INTO applications (id, user_id, job_posting_id, status_updated_at, created_at) VALUES ('x', ?, ?, 'now', 'now')").run(a.user_id, a.job_posting_id)).toThrow(/UNIQUE/);
  });
});

describe("AT-3.2 status changes", () => {
  it("saved → applied sets applied_at once and logs status_changed; moving on keeps applied_at", async () => {
    const jane = await login("jane@example.com");
    const a = (await call(jane, "POST", "/api/applications", { title: "Analyst", company: "Beta" })).body;
    expect(a).toMatchObject({ status: "saved", applied_at: null, source: "manual" });
    const b1 = (await call(jane, "PUT", `/api/applications/${a.id}`, { status: "applied" })).body;
    expect(b1.applied_at).toBeTruthy();
    const b2 = (await call(jane, "PUT", `/api/applications/${a.id}`, { status: "interviewing" })).body;
    expect(b2.applied_at).toBe(b1.applied_at);
    const b3 = (await call(jane, "PUT", `/api/applications/${a.id}`, { status: "applied" })).body;
    expect(b3.applied_at).toBe(b1.applied_at);
    expect(events("status_changed")).toEqual([{ old: "saved", new: "applied" }, { old: "applied", new: "interviewing" }, { old: "interviewing", new: "applied" }]);
    expect((await call(jane, "PUT", `/api/applications/${a.id}`, { status: "hired" })).status).toBe(400);
  });

  it("jumping straight to interviewing still records that they applied", async () => {
    const jane = await login("jane@example.com");
    const a = (await call(jane, "POST", "/api/applications", { title: "Analyst", company: "Beta", status: "interviewing" })).body;
    expect(a.applied_at).toBeTruthy();
  });
});

describe("AT-3.10 hand-added job with a job ad (D1 option C)", () => {
  it("tailoring from the card and downloading keeps one card, now with a resume", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const a = (await call(jane, "POST", "/api/applications", { title: "Data Analyst", company: "Kopi Co", jobDescription: "Data Analyst at Kopi Co. SQL needed.", url: "careers.kopi.example/1" })).body;
    expect(a).toMatchObject({ has_job_ad: true, url: "https://careers.kopi.example/1", resume_id: null });
    const posting = (await call(jane, "GET", `/api/postings/${a.job_posting_id}`)).body;
    expect(posting.raw_text).toBe("Data Analyst at Kopi Co. SQL needed.");
    aiReplies.push(PARSED, OUTPUT);
    const v = (await call(jane, "POST", "/api/resumes", { jobDescription: posting.raw_text, posting_id: posting.id })).body;
    expect(v.posting.id).toBe(posting.id);
    await call(jane, "POST", `/api/resumes/${v.resume.id}/export`, { format: "pdf" });
    const b = await board(jane);
    expect(b.applications).toHaveLength(1);
    expect(b.applications[0]).toMatchObject({ id: a.id, resume_id: v.resume.id, source: "manual" });
    expect(rows("SELECT COUNT(*) n FROM job_postings")[0].n).toBe(1);
    // Someone else's posting id can't be reused
    const bob = await login("bob@example.com");
    await seedBank(env.DB, "bob@example.com", { roles: [{ id: "R1", title: "X", org: "Y", dates: "2022" }], facts: [{ kind: "R1", text: "Did 1 thing" }] });
    expect((await call(bob, "POST", "/api/resumes", { jobDescription: "x", posting_id: posting.id })).status).toBe(404);
  });

  it("validates the form", async () => {
    const jane = await login("jane@example.com");
    expect((await call(jane, "POST", "/api/applications", { title: "", company: "X" })).status).toBe(400);
    expect((await call(jane, "POST", "/api/applications", { title: "A", company: "X", url: "javascript:alert(1)" })).status).toBe(400);
    expect((await call(jane, "POST", "/api/applications", { title: "A", company: "X", notes: "n".repeat(2001) })).status).toBe(400);
  });
});

describe("AT-3.3 / 3.4 / 3.7 the 14-day email", () => {
  async function appliedApp(cookie, company = "Beta", days = 14) {
    const a = (await call(cookie, "POST", "/api/applications", { title: "Analyst", company, status: "applied" })).body;
    backdate(a.id, days);
    return a;
  }

  it("AT-3.3 exactly one email, with job title + company, answer links, unsubscribe header; running again sends nothing", async () => {
    const jane = await login("jane@example.com");
    const a = await appliedApp(jane);
    const r1 = await runOutcomePrompts(env, Date.now(), fakeResend());
    expect(r1).toMatchObject({ due: 1, sent: 1 });
    expect(emails).toHaveLength(1);
    const m = emails[0];
    expect(m.to).toEqual(["jane@example.com"]);
    expect(m.subject).toBe("Did you hear back from Beta?");
    expect(m.text).toContain("Analyst at Beta");
    expect(m.text).toMatch(/https:\/\/backedbyfacts\.com\/app#\/outcome\?t=[0-9a-f]{64}&a=interview/);
    expect(m.headers).toEqual({ "List-Unsubscribe": expect.stringMatching(/^<https:\/\/backedbyfacts\.com\/api\/unsubscribe\/one-click\?t=[0-9a-f]{64}>$/), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(rows("SELECT outcome_prompt_sent_at FROM applications WHERE id = ?", a.id)[0].outcome_prompt_sent_at).toBeTruthy();
    expect(await runOutcomePrompts(env, Date.now(), fakeResend())).toMatchObject({ due: 0, sent: 0 });
    expect(emails).toHaveLength(1);
    // Tokens are stored hashed only
    expect(JSON.stringify(rows("SELECT * FROM email_tokens"))).not.toContain(/t=([0-9a-f]{64})/.exec(m.text)[1]);
  });

  it("AT-3.4 not due yet, or status changed before day 14 → no email", async () => {
    const jane = await login("jane@example.com");
    await appliedApp(jane, "Early", 13);
    const moved = await appliedApp(jane, "Moved", 20);
    await call(jane, "PUT", `/api/applications/${moved.id}`, { status: "interviewing" });
    await call(jane, "POST", "/api/applications", { title: "A", company: "Saved only" });
    expect((await runOutcomePrompts(env, Date.now(), fakeResend())).due).toBe(0);
    expect(emails).toEqual([]);
  });

  it("AT-3.7 unsubscribed users (setting or link, including the one-click POST) get no email", async () => {
    const jane = await login("jane@example.com");
    await appliedApp(jane);
    expect((await call(jane, "PUT", "/api/account/email-prefs", { reminders: false })).body).toEqual({ reminders: false });
    expect((await call(jane, "GET", "/api/me")).body.emailReminders).toBe(false);
    expect((await runOutcomePrompts(env, Date.now(), fakeResend())).due).toBe(0);
    // Turn back on, get one email, then unsubscribe from Gmail's one-click button (cross-site POST)
    await call(jane, "PUT", "/api/account/email-prefs", { reminders: true });
    await runOutcomePrompts(env, Date.now(), fakeResend());
    const unsubUrl = /^<([^>]+)>$/.exec(emails[0].headers["List-Unsubscribe"])[1];
    const res = await worker.fetch(new Request(unsubUrl.replace("https://backedbyfacts.com", ORIGIN), { method: "POST", headers: { origin: "https://mail.google.com", "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }), env);
    expect(res.status).toBe(200);
    expect(rows("SELECT email_reminders FROM users WHERE email = 'jane@example.com'")[0].email_reminders).toBe(0);
    // Second application due → nothing sent
    await appliedApp(jane, "Gamma");
    expect((await runOutcomePrompts(env, Date.now(), fakeResend())).due).toBe(0);
    expect(emails).toHaveLength(1);
    // The other routes still refuse cross-site requests
    expect((await call(jane, "POST", "/api/unsubscribe", { token: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("caps at 80 a run; a failed send is retried the next day", async () => {
    const jane = await login("jane@example.com");
    const uid = rows("SELECT id FROM users")[0].id;
    const old = new Date(Date.now() - 20 * DAY).toISOString();
    const ins = env.DB.raw.prepare("INSERT INTO applications (id, user_id, title, company, status, applied_at, status_updated_at, created_at) VALUES (?, ?, 'A', 'C', 'applied', ?, ?, ?)");
    for (let i = 0; i < 85; i++) ins.run(`a${i}`, uid, old, old, old);
    expect(await runOutcomePrompts(env, Date.now(), fakeResend())).toMatchObject({ due: MAX_EMAILS_PER_RUN, sent: 80 });
    const fail = async () => new Response("down", { status: 500 });
    expect(await runOutcomePrompts(env, Date.now(), fail)).toMatchObject({ due: 5, sent: 0, failed: 5 });
    expect(rows("SELECT COUNT(*) n FROM applications WHERE outcome_prompt_sent_at IS NULL")[0].n).toBe(5);
    expect(await runOutcomePrompts(env, Date.now(), fakeResend())).toMatchObject({ due: 5, sent: 5 });
    void jane;
  });

  it("email not configured → nothing sent, in-app prompt still shows", async () => {
    const jane = await login("jane@example.com");
    const a = await appliedApp(jane);
    delete env.RESEND_API_KEY;
    expect(await runOutcomePrompts(env, Date.now(), fakeResend())).toEqual({ due: 0, sent: 0, failed: 0 });
    expect((await board(jane)).prompts).toEqual([a.id]);
  });
});

describe("AT-3.5 / 3.6 answer links", () => {
  async function emailFor(cookie) {
    const a = (await call(cookie, "POST", "/api/applications", { title: "Analyst", company: "Beta", status: "applied" })).body;
    backdate(a.id, 16);
    await runOutcomePrompts(env, Date.now(), fakeResend());
    const m = emails.at(-1).text;
    return { a, token: /t=([0-9a-f]{64})&a=interview/.exec(m)[1], unsub: /unsubscribe\?t=([0-9a-f]{64})/.exec(m)[1] };
  }

  it("AT-3.5 Interview → outcome interview, status interviewing, logged with days; second use → expired", async () => {
    const jane = await login("jane@example.com");
    const { a, token } = await emailFor(jane);
    expect((await call(null, "POST", "/api/outcome", { token, answer: "interview" })).body).toEqual({ ok: true, company: "Beta", title: "Analyst", answer: "interview" });
    expect((await board(jane)).applications[0]).toMatchObject({ id: a.id, outcome: "interview", status: "interviewing" });
    expect(events("outcome_reported")).toEqual([{ outcome: "interview", days_since_applied: 16 }]);
    expect((await call(null, "POST", "/api/outcome", { token, answer: "rejected" })).body).toEqual({ expired: true });
    expect((await board(jane)).applications[0].outcome).toBe("interview");
  });

  it("AT-3.5 after 30 days → expired, nothing changes", async () => {
    const jane = await login("jane@example.com");
    const { a, token } = await emailFor(jane);
    env.DB.raw.prepare("UPDATE email_tokens SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString());
    expect((await call(null, "POST", "/api/outcome", { token, answer: "interview" })).body).toEqual({ expired: true });
    expect((await board(jane)).applications[0]).toMatchObject({ id: a.id, outcome: null, status: "applied" });
  });

  it("AT-3.6 tampered, made-up, wrong-purpose or bad-answer links are rejected", async () => {
    const jane = await login("jane@example.com");
    const { token, unsub } = await emailFor(jane);
    const tampered = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
    for (const body of [{ token: tampered, answer: "interview" }, { token: "f".repeat(64), answer: "interview" }, { token: "abc", answer: "interview" },
      { token: unsub, answer: "interview" }, { token, answer: "offer" }, {}]) {
      expect((await call(null, "POST", "/api/outcome", body)).body).toEqual({ expired: true });
    }
    expect((await board(jane)).applications[0].outcome).toBe(null);
    expect((await call(null, "POST", "/api/unsubscribe", { token: tampered })).body).toEqual({ expired: true });
  });

  it("no response leaves the card in applied and stops the in-app prompt", async () => {
    const jane = await login("jane@example.com");
    const { a, token } = await emailFor(jane);
    expect((await board(jane)).prompts).toEqual([a.id]);
    await call(null, "POST", "/api/outcome", { token, answer: "no_response" });
    const b = await board(jane);
    expect(b.applications[0]).toMatchObject({ status: "applied", outcome: "no_response" });
    expect(b.prompts).toEqual([]);
  });
});

describe("in-app prompt and follow-up nudge (D3)", () => {
  it("follow-up shows 7–13 days after applying; prompt from day 14; both dismissible", async () => {
    const jane = await login("jane@example.com");
    const a = (await call(jane, "POST", "/api/applications", { title: "A", company: "B", status: "applied" })).body;
    backdate(a.id, 8);
    expect(await board(jane)).toMatchObject({ followups: [a.id], prompts: [] });
    await call(jane, "POST", `/api/applications/${a.id}/dismiss`, { what: "followup" });
    expect((await board(jane)).followups).toEqual([]);
    backdate(a.id, 15);
    expect((await board(jane)).prompts).toEqual([a.id]);
    expect((await call(jane, "POST", `/api/applications/${a.id}/outcome`, { answer: "rejected" })).body).toMatchObject({ outcome: "rejected", status: "rejected" });
  });
});

describe("AT-3.8 stats", () => {
  it("10 applied, 4 with any response, 2 interviews → 40% and 20%", () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const mk = (status, extra = {}) => ({ status, applied_at: "2026-11-01", created_at: "2026-11-01", outcome: null, match_score: null, ...extra });
    const apps = [
      mk("interviewing", { match_score: 80 }), mk("offer", { match_score: 75 }),
      mk("rejected", { match_score: 40 }), mk("applied", { outcome: "rejected", match_score: 50 }),
      ...Array.from({ length: 6 }, () => mk("applied", { match_score: 45 })),
      { status: "saved", applied_at: null, created_at: "2026-10-01", outcome: null, match_score: 90 },
    ];
    expect(stats(apps, now)).toEqual({
      this_month: 10, applied: 10, response_rate: 40, interview_rate: 20,
      avg_match_interviewed: null, // only 2 interviewed: not enough data
      avg_match_not_interviewed: 45,
    });
    expect(stats([], now)).toMatchObject({ applied: 0, response_rate: null, interview_rate: null });
  });
});

describe("AT-3.9 anonymous outcome data", () => {
  it("every tailored application with an outcome joins to match score, sourced % and seniority; admin sees counts only", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    await tailorAndDownload(jane);
    const [app] = (await board(jane)).applications;
    await call(jane, "PUT", `/api/applications/${app.id}`, { status: "applied" });
    await call(jane, "POST", `/api/applications/${app.id}/outcome`, { answer: "interview" });
    await call(jane, "POST", "/api/applications", { title: "Hand", company: "Added", status: "rejected" }); // no resume: not in the join
    const { outcomeRows } = await import("../src/applications.js");
    const data = await outcomeRows(env.DB);
    expect(data).toEqual([{ interviewed: 1, match_score: expect.any(Number), sourced_pct: 100, seniority: "junior" }]);
    const admin = await login("boss@example.com");
    env.DB.raw.prepare("UPDATE users SET is_admin = 1 WHERE email = 'boss@example.com'").run();
    const t = (await call(admin, "GET", "/api/admin/tracker")).body;
    expect(t).toMatchObject({ byStatus: { interviewing: 1, rejected: 1 }, withOutcome: 1 });
    expect(JSON.stringify(t)).not.toMatch(/Kopi|Data Analyst|jane|Hand|Added/);
    expect((await call(jane, "GET", "/api/admin/tracker")).status).toBe(403);
  });
});

describe("AT-X.1 / X.2 / X.3 privacy", () => {
  it("another user's applications and postings → 404, nothing changes", async () => {
    const jane = await login("jane@example.com");
    const a = (await call(jane, "POST", "/api/applications", { title: "Secret", company: "Hidden Co", jobDescription: "job ad text" })).body;
    const bob = await login("bob@example.com");
    for (const [m, p, b] of [["PUT", `/api/applications/${a.id}`, { status: "applied" }], ["DELETE", `/api/applications/${a.id}`],
      ["POST", `/api/applications/${a.id}/outcome`, { answer: "interview" }], ["POST", `/api/applications/${a.id}/dismiss`, { what: "prompt" }],
      ["GET", `/api/postings/${a.job_posting_id}`]]) {
      const r = await call(bob, m, p, b);
      expect([p, r.status]).toEqual([p, 404]);
      expect(JSON.stringify(r.body)).not.toMatch(/Secret|Hidden/);
    }
    expect((await board(bob)).applications).toEqual([]);
    expect((await board(jane)).applications[0].status).toBe("saved");
  });

  it("download my data includes applications and the email setting; account delete erases them and tokens", async () => {
    const jane = await login("jane@example.com");
    const a = (await call(jane, "POST", "/api/applications", { title: "A", company: "B", status: "applied" })).body;
    backdate(a.id, 15);
    await runOutcomePrompts(env, Date.now(), fakeResend());
    const data = (await call(jane, "GET", "/api/account/export")).body;
    expect(data.applications).toHaveLength(1);
    expect(data.emailReminders).toBe(true);
    expect((await call(jane, "POST", "/api/account/delete", { confirm: "DELETE" })).status).toBe(200);
    expect(rows("SELECT COUNT(*) n FROM applications")[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) n FROM email_tokens")[0].n).toBe(0);
  });

  it("deleting a job posting keeps the card but unlinks it", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const v = await tailorAndDownload(jane);
    await call(jane, "DELETE", `/api/postings/${v.posting.id}`);
    expect((await board(jane)).applications[0]).toMatchObject({ job_posting_id: null, resume_id: null, title: "Data Analyst" });
  });
});
