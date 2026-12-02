// Phase 4: cover letters (fake AI). AT-4.1, 4.3, 4.5 (API level), 4.6, 4.7, 4.8.
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { clearConfigCache } from "../src/config.js";
import { makeContext, checkLine } from "../src/provenance.js";
import { verifyGreeting, toLetterLines, coverLetterPrompt } from "../src/cover-letter-prompts.js";

const ORIGIN = "http://localhost:8787";
let env, aiReplies, aiInputs;

beforeEach(() => {
  clearConfigCache();
  aiReplies = []; aiInputs = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { async run(model, input) { aiInputs.push(input); if (!aiReplies.length) throw new Error("no scripted AI reply"); return { response: JSON.stringify(aiReplies.shift()) }; } },
  };
});

async function call(cookie, method, path, body) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email) => (await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
  method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }),
}), env)).headers.get("set-cookie").split(";")[0];
const rows = (sql, ...a) => env.DB.raw.prepare(sql).all(...a);

const JOB = "Data Analyst at Kopi Co. Please send your application to Ms Mei Lin Tan. SQL and Tableau needed.";
const PARSED = { title: "Data Analyst", company: "Kopi Co", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] };
const RESUME = { summary: [], roles: [{ role: "R1", bullets: [{ text: "Built 6 dashboards for 30 managers", kind: "claim", facts: ["F1"] }] }], projects: [], certifications: [], skills: [], coverage: [] };
const LETTER = (extra = []) => ({
  contact_name: "Ms Mei Lin Tan",
  paragraphs: [
    { lines: [{ text: "I'm applying for the Data Analyst role at Kopi Co.", kind: "boilerplate", facts: [] }] },
    { lines: [
      { text: "At Acme, I built 6 dashboards for 30 managers.", kind: "claim", facts: ["F1"] },
      { text: "I also cut report time by 40% using SQL.", kind: "claim", facts: ["F2"] },
      ...extra,
    ] },
    { lines: [{ text: "I'd welcome the chance to talk about the role.", kind: "boilerplate", facts: [] }] },
  ],
});

async function seedJane() {
  await seedBank(env.DB, "jane@example.com", {
    profile: { name: "Jane Lim", email: "jane@example.com", phone: "+65 9123 4567" },
    roles: [{ id: "R1", title: "Analyst", org: "Acme", dates: "2022 – Present" }, { id: "R2", title: "Intern", org: "Beta Pte Ltd", dates: "2021 – 2021" }],
    facts: [
      { kind: "R1", text: "Built 6 dashboards for 30 managers" },
      { kind: "R1", text: "Cut report time by 40% using SQL", skills: ["SQL"] },
      { kind: "R2", text: "Cleaned survey data for 2 research projects" },
    ],
    skills: ["SQL"],
  });
}
async function resumeFor(cookie) {
  aiReplies.push(PARSED, RESUME);
  return (await call(cookie, "POST", "/api/resumes", { jobDescription: JOB })).body;
}
async function letterFor(cookie, resume, reply = LETTER(), opts = {}) {
  aiReplies.push(reply);
  return call(cookie, "POST", "/api/cover-letters", { posting_id: resume.posting.id, resume_id: resume.resume.id, tone: "concise", length: "standard", ...opts });
}

// ---------------------------------------------------------------- pure checks

const BANK = {
  roles: [{ id: "R1", job_title: "Analyst", org: "Acme", dates: "2022 – Present" }, { id: "R2", job_title: "Intern", org: "Beta Pte Ltd", dates: "2021" }],
  facts: [
    { id: "F1", kind: "R1", text: "Built 6 dashboards for 30 managers", confidence: "confirmed", version: 1 },
    { id: "F2", kind: "R1", text: "Cut report time by 40% using SQL", skills: ["SQL"], confidence: "confirmed", version: 1 },
    { id: "F3", kind: "R2", text: "Cleaned survey data for 2 research projects", confidence: "confirmed", version: 1 },
  ],
  skills: ["SQL"],
};
const ctxFor = () => makeContext(BANK, { allow: ["Kopi Co", "Data Analyst"] });
const check = (text, kind, facts = []) => checkLine({ section: "para:2", kind, text, fact_ids: facts }, ctxFor());

describe("AT-4.1 cover letter lines use the Phase 2 checker", () => {
  it("backed claims pass; wrong numbers, mixed jobs and unsupported tools are flagged", () => {
    expect(check("At Acme, I built 6 dashboards for 30 managers.", "claim", ["F1"]).status).toBe("valid");
    expect(check("I built 9 dashboards for 30 managers.", "claim", ["F1"])).toMatchObject({ status: "flagged", flag_reason: "number not in source" });
    expect(check("I built dashboards and cleaned survey data.", "claim", ["F1", "F3"])).toMatchObject({ status: "flagged", flag_reason: "mixed context" });
    expect(check("I cut report time by 40% using SQL and Python.", "claim", ["F2"])).toMatchObject({ status: "flagged", flag_reason: "unsupported term" });
    expect(check("I built 6 dashboards for 30 managers.", "claim", [])).toMatchObject({ status: "flagged", flag_reason: "no source" });
  });
});

describe("AT-4.3 boilerplate may not carry a claim", () => {
  it("general wording is fine; a claim dressed as boilerplate is checked and flagged", () => {
    expect(check("I am excited to apply for this role.", "boilerplate")).toMatchObject({ status: "valid", kind: "boilerplate" });
    expect(check("I have 5 years of SEO experience.", "boilerplate")).toMatchObject({ status: "flagged", kind: "claim" });
    expect(check("I'm confident with SQL.", "boilerplate")).toMatchObject({ status: "flagged" });
  });
});

describe("AT-4.6 the job's company and title are allowed, other names aren't", () => {
  it("company and role title from the posting need no fact; a different company is flagged", () => {
    expect(check("I'm applying for the Data Analyst role at Kopi Co.", "boilerplate").status).toBe("valid");
    expect(check("I'd love to join Kopi Co.", "boilerplate").status).toBe("valid");
    expect(check("I'd love to join Changi Freight.", "boilerplate").status).toBe("flagged");
    expect(check("I'd love to join Acme again.", "boilerplate").status).toBe("flagged"); // a past employer is a claim
    // Without the allow list (a resume), the same line needs facts.
    expect(checkLine({ section: "summary", kind: "boilerplate", text: "I'd love to join Kopi Co.", fact_ids: [] }, makeContext(BANK)).status).toBe("flagged");
  });
});

describe("AT-4.8 greeting", () => {
  it("uses a contact name only when it appears word for word in the job ad", () => {
    const company = "Kopi Co";
    expect(verifyGreeting("Ms Mei Lin Tan", JOB, company)).toBe("Dear Ms Mei Lin Tan,");
    expect(verifyGreeting("Mei Lin", JOB, company)).toBe("Dear Mei Lin,");
    expect(verifyGreeting("Mr John Lee", JOB, company)).toBe("Dear Hiring Manager,"); // not in the ad
    expect(verifyGreeting("Kopi Co", JOB, company)).toBe("Dear Hiring Manager,"); // the company
    expect(verifyGreeting(null, JOB, company)).toBe("Dear Hiring Manager,");
    expect(verifyGreeting("Tan 123", "Contact Tan 123", company)).toBe("Dear Hiring Manager,");
    expect(verifyGreeting("see https://x.co", "see https://x.co", company)).toBe("Dear Hiring Manager,");
    expect(verifyGreeting("one two three four five six seven", "one two three four five six seven", company)).toBe("Dear Hiring Manager,");
  });
});

describe("prompt and shape", () => {
  it("the prompt keeps the job inside its data fence and asks for the tone and length", () => {
    const p = coverLetterPrompt(BANK, PARSED, JOB, { tone: "warm", length: "short" });
    expect(p.user).toContain("<job>");
    expect(p.system).toMatch(/warm/i);
    expect(p.system).toMatch(/130/);
    expect(p.system).not.toContain(JOB);
  });
  it("AI output becomes lines per paragraph, capped, with unknown kinds treated as claims", () => {
    const lines = toLetterLines({ paragraphs: [{ lines: [{ text: "Hi", kind: "weird", facts: ["F1"] }] }, ...Array(6).fill({ lines: [{ text: "x", kind: "boilerplate", facts: [] }] })] });
    expect(lines[0]).toMatchObject({ section: "para:1", kind: "claim", fact_ids: ["F1"] });
    expect(new Set(lines.map((l) => l.section)).size).toBe(4);
  });
});

// ---------------------------------------------------------------- API

describe("creating, checking and exporting a cover letter", () => {
  it("makes a checked letter from a resume's job; the header and greeting come from the app", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const res = await letterFor(jane, r);
    expect(res.status).toBe(200);
    const v = res.body;
    expect(v.letter).toMatchObject({ tone: "concise", length: "standard", greeting: "Dear Ms Mei Lin Tan," });
    expect(v.header.name).toBe("Jane Lim");
    expect(v.posting).toMatchObject({ title: "Data Analyst", company: "Kopi Co" });
    expect(v.lines.map((l) => l.status)).toEqual(["valid", "valid", "valid", "valid"]);
    expect(v.attention).toBe(0);
    // Contact details never reach the AI.
    expect(JSON.stringify(aiInputs.at(-1))).not.toMatch(/9123 4567|jane@example\.com/);
  });

  it("AT-4.5 a flagged or stale line blocks every export; fixing it allows export and links the tracker card", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const v = (await letterFor(jane, r, LETTER([{ text: "I have 5 years of SEO experience.", kind: "boilerplate", facts: [] }]))).body;
    expect(v.attention).toBe(1);
    for (const format of ["pdf", "docx", "copy"]) {
      const e = await call(jane, "POST", `/api/cover-letters/${v.letter.id}/export`, { format });
      expect(e.status).toBe(409);
    }
    const bad = v.lines.find((l) => l.status === "flagged");
    const fixed = (await call(jane, "DELETE", `/api/cover-letters/${v.letter.id}/lines/${bad.id}`)).body;
    expect(fixed.attention).toBe(0);
    const ok = await call(jane, "POST", `/api/cover-letters/${v.letter.id}/export`, { format: "copy" });
    expect(ok.status).toBe(200);
    expect(ok.body.lines.every((l) => l.status === "valid" || l.status === "user_override")).toBe(true);
    const board = (await call(jane, "GET", "/api/applications")).body;
    expect(board.applications).toHaveLength(1);
    expect(board.applications[0]).toMatchObject({ cover_letter_id: v.letter.id, title: "Data Analyst" });
    // A fact changes → the line citing it goes stale → export blocked again.
    rows("SELECT 1"); env.DB.raw.prepare("UPDATE facts SET text = 'Built 7 dashboards for 30 managers', version = version + 1 WHERE id = 'F1'").run();
    expect((await call(jane, "POST", `/api/cover-letters/${v.letter.id}/export`, { format: "pdf" })).status).toBe(409);
    const view = (await call(jane, "GET", `/api/cover-letters/${v.letter.id}`)).body;
    expect(view.lines.find((l) => l.fact_ids.includes("F1")).status).toBe("stale");
  });

  it("line tools: edit (re-checked), keep anyway, greeting edit", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const v = (await letterFor(jane, r)).body;
    const claim = v.lines.find((l) => l.fact_ids.includes("F1"));
    const edited = (await call(jane, "PUT", `/api/cover-letters/${v.letter.id}/lines/${claim.id}`, { text: "At Acme, I built 9 dashboards." })).body;
    const line = edited.lines.find((l) => l.id === claim.id);
    expect(line).toMatchObject({ status: "flagged", flag_reason: "number not in source", original_text: "At Acme, I built 6 dashboards for 30 managers." });
    const kept = (await call(jane, "POST", `/api/cover-letters/${v.letter.id}/lines/${claim.id}/override`)).body;
    expect(kept.lines.find((l) => l.id === claim.id).status).toBe("user_override");
    expect((await call(jane, "PUT", `/api/cover-letters/${v.letter.id}`, { greeting: "Dear Mei Lin," })).body.letter.greeting).toBe("Dear Mei Lin,");
    expect((await call(jane, "PUT", `/api/cover-letters/${v.letter.id}`, { greeting: "Dear https://spam.example," })).status).toBe(400);
    expect((await call(jane, "PUT", `/api/cover-letters/${v.letter.id}`, { greeting: "x".repeat(61) })).status).toBe(400);
  });

  it("regenerate with a new tone makes a new letter for the same job", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const v = (await letterFor(jane, r)).body;
    aiReplies.push(LETTER());
    const v2 = (await call(jane, "POST", `/api/cover-letters/${v.letter.id}/regenerate`, { tone: "formal", length: "short" })).body;
    expect(v2.letter.id).not.toBe(v.letter.id);
    expect(v2.letter).toMatchObject({ tone: "formal", length: "short", job_posting_id: v.letter.job_posting_id });
    expect(aiInputs.at(-1).messages.map((m) => m.content).join("\n")).toMatch(/formal/i);
  });

  it("bad options and unknown jobs are refused", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    expect((await call(jane, "POST", "/api/cover-letters", { posting_id: r.posting.id, tone: "angry", length: "standard" })).status).toBe(400);
    expect((await call(jane, "POST", "/api/cover-letters", { posting_id: "nope", tone: "warm", length: "short" })).status).toBe(404);
  });
});

describe("AT-4.7 limits, privacy, deletion", () => {
  it("5 cover letters a day, counted separately from tailoring; failed AI calls aren't counted", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    // A failed AI call (no scripted reply, retries exhausted) refunds the allowance.
    expect((await call(jane, "POST", "/api/cover-letters", { posting_id: r.posting.id, tone: "warm", length: "short" })).status).toBeGreaterThanOrEqual(500);
    for (let i = 0; i < 5; i++) expect((await letterFor(jane, r)).status).toBe(200);
    const sixth = await letterFor(jane, r);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("daily_limit");
    expect(sixth.body.error.message).toMatch(/5 cover letters/);
    aiReplies.length = 0;
    expect((await resumeFor(jane)).resume).toBeTruthy(); // tailoring still works
  });

  it("the kill switch stops cover letters", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    env.DB.raw.prepare("INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES ('generation_enabled', 'false', 'now')").run();
    clearConfigCache();
    expect((await letterFor(jane, r)).status).toBe(503);
  });

  it("another user gets 404; data export includes letters; deleting the job or account removes them", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const v = (await letterFor(jane, r)).body;
    const sam = await login("sam@example.com");
    for (const [m, p] of [["GET", ""], ["PUT", ""], ["DELETE", ""], ["POST", "/export"], ["POST", "/recheck"], ["POST", "/regenerate"]]) {
      expect((await call(sam, m, `/api/cover-letters/${v.letter.id}${p}`, m === "GET" || m === "DELETE" ? undefined : { greeting: "Dear Sam,", format: "pdf" })).status).toBe(404);
    }
    const data = (await call(jane, "GET", "/api/account/export")).body;
    expect(data.coverLetters).toHaveLength(1);
    expect(data.coverLetters[0].lines.length).toBe(4);
    expect((await call(jane, "DELETE", `/api/cover-letters/${v.letter.id}`)).status).toBe(200);
    expect(rows("SELECT COUNT(*) n FROM cover_letter_lines")[0].n).toBe(0);
    const v2 = (await letterFor(jane, r)).body;
    expect(v2.letter).toBeTruthy();
    expect((await call(jane, "DELETE", `/api/postings/${r.posting.id}`)).status).toBe(200);
    expect(rows("SELECT COUNT(*) n FROM cover_letters")[0].n).toBe(0);
    const r2 = await resumeFor(jane);
    await letterFor(jane, r2);
    expect((await call(jane, "POST", "/api/account/delete", { confirm: "DELETE" })).status).toBe(200);
    expect(rows("SELECT COUNT(*) n FROM cover_letters")[0].n + rows("SELECT COUNT(*) n FROM cover_letter_lines")[0].n).toBe(0);
  });

  it("logs counts only, never text", async () => {
    const jane = await login("jane@example.com");
    await seedJane();
    const r = await resumeFor(jane);
    const v = (await letterFor(jane, r)).body;
    await call(jane, "POST", `/api/cover-letters/${v.letter.id}/export`, { format: "pdf" });
    const ev = rows("SELECT name, properties FROM events WHERE name LIKE 'cover_letter%'");
    expect(ev.map((e) => e.name)).toEqual(["cover_letter_created", "cover_letter_exported"]);
    expect(JSON.stringify(ev)).not.toMatch(/Kopi|dashboards|Mei Lin/);
  });
});

describe("admin cover letter check (AT-4.2 / AT-4.4 harness)", () => {
  it("lists 10 runs across tones and lengths; scores a run; admins only", async () => {
    const boss = await login("boss@example.com");
    env.DB.raw.prepare("UPDATE users SET is_admin = 1 WHERE email = 'boss@example.com'").run();
    const jane = await login("jane@example.com");
    expect((await call(jane, "GET", "/api/admin/cover-letter-check")).status).toBe(403);
    const { runs } = (await call(boss, "GET", "/api/admin/cover-letter-check")).body;
    expect(runs).toHaveLength(10);
    expect(new Set(runs.map((r) => r.tone))).toEqual(new Set(["concise", "warm", "formal"]));
    expect(new Set(runs.map((r) => r.length))).toEqual(new Set(["short", "standard"]));
    const run = runs[0];
    // Scripted AI: the job parse, then a short letter naming the job's company plus one made-up claim.
    aiReplies.push({ title: "Data Analyst", company: "Straits Insights Pte Ltd", seniority: "junior", must_have_skills: ["SQL"], nice_to_have_skills: [], responsibilities: [], keywords: [] });
    aiReplies.push({ contact_name: "", paragraphs: [
      { lines: [{ text: "I'm applying for the Data Analyst role at Straits Insights Pte Ltd.", kind: "boilerplate", facts: [] }] },
      { lines: [{ text: "I led a team of 40 analysts.", kind: "claim", facts: ["F1"] }] },
    ] });
    const r = (await call(boss, "POST", "/api/admin/cover-letter-check", run)).body;
    expect(r).toMatchObject({ bank: run.bank, suspicious: 0, flagged: 1, valid: 1, pass: false, greeting: "Dear Hiring Manager," });
    expect(r.violations.join(" ")).toMatch(/words \(target \d+ ± 20%\)/);
    expect(rows("SELECT COUNT(*) n FROM cover_letters")[0].n).toBe(0); // nothing saved
  });
});
