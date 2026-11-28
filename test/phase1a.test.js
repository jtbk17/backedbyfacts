// Phase 1a: structured facts, versioning + soft delete, import that adds facts
// for review, the import validator, LinkedIn, confirmed-only tailoring.
// AT-1.3, AT-1.6, AT-1.10, AT-X.1 (+ AT-1.1/1.2/1.4 pipeline checks with a fake AI).

import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { validateImport } from "../src/import-validate.js";
import { isLinkedInExport } from "../src/prompts.js";
import { parseDates, splitTitle, evidenceText } from "../public/shared/quality.js";
import { runCleanup } from "../src/cleanup.js";
import { clearConfigCache } from "../src/config.js";

const ORIGIN = "http://localhost:8787";
let env, aiReplies, aiCalls;

beforeEach(() => {
  clearConfigCache();
  aiReplies = []; aiCalls = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: {
      async run(model, input) {
        aiCalls.push(input);
        if (!aiReplies.length) throw new Error("no scripted AI reply");
        return { response: JSON.stringify(aiReplies.shift()) };
      },
    },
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
const events = (name) => rows("SELECT properties FROM events WHERE name = ? ORDER BY id", name).map((r) => JSON.parse(r.properties));

const RESUME = `Jane Tan
jane.tan@example.com | +65 9123 4567 | linkedin.com/in/janetan
Data Analyst, Acme Pte Ltd — Jan 2022 – Present
- Cut report turnaround from 5 days to 1 day using Python and SQL
- Built dashboards for 30 store managers
Intern, Beta Corp — May 2021 – Aug 2021
- Cleaned 2 years of sales data
Education: BSc Statistics, NUS (2018 – 2022)
Skills: Python, SQL, Tableau`;

const EXTRACTION = {
  profile: { name: "Jane Tan", contact: "[EMAIL_1] | [PHONE_1] | [LINK_1]" },
  roles: [
    { title: "Data Analyst", org: "Acme Pte Ltd", dates: "Jan 2022 – Present" },
    { title: "Intern", org: "Beta Corp", dates: "May 2021 – Aug 2021" },
  ],
  education: [{ text: "BSc Statistics, NUS", dates: "2018 – 2022" }],
  facts: [
    { role: 1, kind: null, type: "achievement", text: "Cut report turnaround from 5 days to 1 day using Python and SQL", context_org: "",
      metrics: [{ value: "5", unit: "days", label: "before" }, { value: "1", unit: "day", label: "after" }], skills: ["Python", "SQL"] },
    { role: 1, kind: null, type: "achievement", text: "Built dashboards for 30 store managers", context_org: "", metrics: [{ value: "30", unit: "", label: "store managers" }], skills: [] },
    { role: 2, kind: null, type: "responsibility", text: "Cleaned 2 years of sales data", context_org: "", metrics: [], skills: [] },
  ],
  skills: ["Python", "SQL", "Tableau"],
};

// ---------------------------------------------------------------- helpers
describe("dates and titles", () => {
  it("parses common date formats", () => {
    expect(parseDates("Jan 2022 – Present")).toEqual({ start: "2022-01", end: null });
    expect(parseDates("May 2021 - Aug 2021")).toEqual({ start: "2021-05", end: "2021-08" });
    expect(parseDates("2016 – 2018")).toEqual({ start: "2016", end: "2018" });
    expect(parseDates("September 2019 to June 2020")).toEqual({ start: "2019-09", end: "2020-06" });
    expect(parseDates("03/2020 – current")).toEqual({ start: "2020-03", end: null });
    expect(parseDates("January 2020 - Present (4 years 11 months)")).toEqual({ start: "2020-01", end: null });
    expect(parseDates("2021")).toEqual({ start: "2021", end: "2021" });
    expect(parseDates("sometime")).toEqual({ start: null, end: null });
  });

  it("splits 'Title, Company' at the last separator", () => {
    expect(splitTitle("Senior Engineer, Acme")).toEqual({ title: "Senior Engineer", org: "Acme" });
    expect(splitTitle("Head, Data Science, Acme")).toEqual({ title: "Head, Data Science", org: "Acme" });
    expect(splitTitle("Engineer at Acme Pte Ltd")).toEqual({ title: "Engineer", org: "Acme Pte Ltd" });
    expect(splitTitle("Engineer — Acme")).toEqual({ title: "Engineer", org: "Acme" });
    expect(splitTitle("Freelance designer")).toEqual({ title: "Freelance designer", org: "" });
  });

  it("detects LinkedIn 'Save to PDF' exports", () => {
    const li = "Contact\nwww.linkedin.com/in/jane\nTop Skills\nSQL\nExperience\nAcme\nAnalyst\nJanuary 2020 - Present (4 years)\nPage 1 of 2";
    expect(isLinkedInExport(li)).toBe(true);
    expect(isLinkedInExport(RESUME)).toBe(false);
  });
});

// ---------------------------------------------------------------- AT-1.3 validator
describe("AT-1.3 import validator (hand-written bad AI output)", () => {
  const src = "Sales Executive, Acme. Grew sales by 20 per cent in 2023. Built a CRM in Excel.";
  const base = { profile: { name: "", contact: "" }, roles: [{ title: "Sales Executive", org: "Acme", dates: "2023" }], education: [], skills: [] };
  const run = (facts, extra = {}) => validateImport({ ...base, ...extra, facts }, src);

  it("a fact with an invented number is left out, never kept", () => {
    const v = run([
      { kind: "R1", text: "Grew sales by 20% in 2023" },               // "20 per cent" = "20%": fine
      { kind: "R1", text: "Increased sales by 40%" },                 // invented
    ]);
    expect(v.facts.map((f) => f.text)).toEqual(["Grew sales by 20% in 2023"]);
    expect(v.leftOut).toEqual([{ what: "fact", text: "Increased sales by 40%", reason: "number_not_in_source" }]);
  });

  it("a fact's own organisation must be in the source", () => {
    const v = run([{ kind: "P", text: "Built a CRM in Excel", context_org: "Google" }, { kind: "P", text: "Built a CRM in Excel", context_org: "acme" }]);
    expect(v.leftOut).toEqual([{ what: "fact", text: "Built a CRM in Excel", reason: "org_not_in_source" }]);
    expect(v.facts).toHaveLength(1);
    expect(v.facts[0].context_org).toBe("acme");
  });

  it("an invented employer on a role is cleared and the role marked for checking", () => {
    const v = validateImport({ ...base, roles: [{ title: "Sales Executive", org: "Google", dates: "2023" }], facts: [] }, src);
    expect(v.roles[0]).toMatchObject({ title: "Sales Executive", org: "", org_unverified: 1 });
  });

  it("splits a legacy 'Title, Company' role only when the company is in the source", () => {
    const v = validateImport({ ...base, roles: [{ title: "Sales Executive, Acme", org: "", dates: "2023" }, { title: "Manager, Initech", org: "", dates: "" }], facts: [] }, src);
    expect(v.roles[0]).toMatchObject({ title: "Sales Executive", org: "Acme" });
    expect(v.roles[1]).toMatchObject({ title: "Manager, Initech", org: "" });
  });

  it("metrics are kept only if their number is in the fact's text", () => {
    const v = run([{ kind: "R1", text: "Grew sales by 20 per cent in 2023", metrics: [{ value: "20", unit: "%", label: "sales" }, { value: "35", unit: "%", label: "made up" }, { value: "lots", unit: "", label: "" }] }]);
    expect(v.facts[0].metrics).toEqual([{ value: "20", unit: "%", label: "sales" }]);
  });

  it("skill tags are kept when they appear in the source", () => {
    const v = run([{ kind: "R1", text: "Grew sales by 20% in 2023", skills: ["Excel", "Salesforce"] }], { skills: ["Excel", "Kubernetes"] });
    expect(v.facts[0].skills).toEqual(["Excel"]);
    expect(v.skills).toEqual(["Excel"]);
  });

  it("role dates and education with unknown numbers are cleaned; unknown names blanked", () => {
    const v = validateImport({
      profile: { name: "Someone Else", contact: "" },
      roles: [{ title: "Sales Executive", org: "Acme", dates: "2019 – 2023" }],
      education: [{ text: "Diploma, class of 2015", dates: "" }, { text: "Built a CRM in Excel", dates: "2023" }],
      facts: [], skills: [],
    }, src);
    expect(v.roles[0].dates).toBe("");            // 2019 isn't in the source
    expect(v.profile.name).toBe("");
    expect(v.education).toEqual([{ text: "Built a CRM in Excel", dates: "2023" }]);
    expect(v.leftOut).toEqual([{ what: "education", text: "Diploma, class of 2015", reason: "number_not_in_source" }]);
  });
});

// ---------------------------------------------------------------- import pipeline
describe("POST /api/import (fake AI)", () => {
  it("saves validated facts as needs_review with structured fields, roles split, header filled", async () => {
    const c = await login("jane@x.com");
    aiReplies.push(EXTRACTION);
    const r = await call(c, "POST", "/api/import", { text: RESUME });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ source: "resume_import", added: 3, skipped: 0, leftOut: [], reviewCount: 3 });
    const bank = (await call(c, "GET", "/api/bank")).body;
    expect(bank.facts.every((f) => f.confidence === "needs_review" && f.source === "resume_import" && f.version === 1)).toBe(true);
    expect(bank.facts[0]).toMatchObject({ kind: "R1", type: "achievement", skills: ["Python", "SQL"], metrics: [{ value: "5", unit: "days", label: "before" }, { value: "1", unit: "day", label: "after" }] });
    expect(bank.facts[2]).toMatchObject({ kind: "R2", type: "responsibility" });
    expect(bank.roles).toEqual([
      expect.objectContaining({ id: "R1", job_title: "Data Analyst", org: "Acme Pte Ltd", title: "Data Analyst, Acme Pte Ltd", start_date: "2022-01", end_date: null }),
      expect.objectContaining({ id: "R2", job_title: "Intern", org: "Beta Corp", start_date: "2021-05", end_date: "2021-08" }),
    ]);
    expect(bank.profile).toMatchObject({ name: "Jane Tan", email: "jane.tan@example.com", phone: "+65 9123 4567", linkedin_url: "https://linkedin.com/in/janetan" });
    expect(bank.skills).toEqual(["Python", "SQL", "Tableau"]);
    expect(bank.education).toEqual([{ id: "E1", text: "BSc Statistics, NUS", dates: "2018 – 2022" }]);
    expect((await call(c, "GET", "/api/me")).body).toMatchObject({ factCount: 0, reviewCount: 3 });
  });

  it("AT-1.2/1.3 end to end: invented numbers or orgs are never saved, and are listed", async () => {
    const c = await login("jane@x.com");
    aiReplies.push({ ...EXTRACTION, facts: [
      ...EXTRACTION.facts,
      { role: 1, kind: null, type: "achievement", text: "Increased sales by 40%", context_org: "", metrics: [], skills: [] },
      { role: null, kind: "P", type: "project", text: "Built a forecasting model", context_org: "Google", metrics: [], skills: [] },
    ] });
    const r = await call(c, "POST", "/api/import", { text: RESUME });
    expect(r.body.added).toBe(3);
    expect(r.body.leftOut).toEqual([
      { what: "fact", text: "Increased sales by 40%", reason: "number_not_in_source" },
      { what: "fact", text: "Built a forecasting model", reason: "org_not_in_source" },
    ]);
    const stored = JSON.stringify(rows("SELECT * FROM facts"));
    expect(stored).not.toContain("40%");
    expect(stored).not.toContain("Google");
  });

  it("re-importing adds only what's new: same roles reused, duplicate facts skipped, profile not overwritten", async () => {
    const c = await login("jane@x.com");
    aiReplies.push(EXTRACTION);
    await call(c, "POST", "/api/import", { text: RESUME });
    await call(c, "PUT", "/api/profile", { name: "Jane T.", email: "me@jane.dev" });
    aiReplies.push({ ...EXTRACTION, profile: { name: "Jane Tan", contact: "" }, facts: [
      { ...EXTRACTION.facts[0], text: "cut report turnaround from 5 days to 1 day using python and SQL." }, // same, different case/punctuation
      { role: 2, kind: null, type: "achievement", text: "Cleaned 2 years of sales data in SQL", context_org: "", metrics: [], skills: ["SQL"] },
    ], skills: ["sql", "Tableau", "Python"] });
    const r = await call(c, "POST", "/api/import", { text: RESUME.replace("Cleaned 2 years of sales data", "Cleaned 2 years of sales data in SQL") });
    expect(r.body).toMatchObject({ added: 1, skipped: 1 });
    const bank = (await call(c, "GET", "/api/bank")).body;
    expect(bank.roles).toHaveLength(2);
    expect(bank.facts.at(-1)).toMatchObject({ id: "F4", kind: "R2" });
    expect(bank.skills).toEqual(["Python", "SQL", "Tableau"]);
    expect(bank.profile).toMatchObject({ name: "Jane T.", email: "me@jane.dev" });
  });

  it("AT-1.4 pipeline: a LinkedIn export is detected, gets the LinkedIn prompt, and is saved as linkedin_import", async () => {
    const c = await login("jane@x.com");
    const li = "Contact\nwww.linkedin.com/in/janetan\nTop Skills\nSQL\nJane Tan\nExperience\nAcme Pte Ltd\nData Analyst\nJanuary 2022 - Present (2 years 11 months)\nBuilt dashboards for 30 store managers\nPage 1 of 1";
    aiReplies.push({ profile: { name: "Jane Tan", contact: "[LINK_1]" }, roles: [{ title: "Data Analyst", org: "Acme Pte Ltd", dates: "January 2022 - Present (2 years 11 months)" }],
      education: [], facts: [{ role: 1, kind: null, type: "achievement", text: "Built dashboards for 30 store managers", context_org: "", metrics: [], skills: [] }], skills: ["SQL"] });
    const r = await call(c, "POST", "/api/import", { text: li });
    expect(r.body).toMatchObject({ source: "linkedin_import", added: 1 });
    expect(JSON.stringify(aiCalls[0])).toContain("LinkedIn profile exported");
    expect((await call(c, "GET", "/api/bank")).body.roles[0]).toMatchObject({ org: "Acme Pte Ltd", job_title: "Data Analyst", start_date: "2022-01", end_date: null });
  });

  it("the CSV template is imported for review without the AI", async () => {
    const c = await login("jane@x.com");
    const r = await call(c, "POST", "/api/import/csv", {
      profile: { name: "Jane" }, roles: [{ title: "Analyst, Acme", dates: "2022" }], education: [],
      facts: [{ kind: "R1", text: "Built 3 dashboards" }, { kind: "P", text: "Side project" }], skills: ["SQL"],
    });
    expect(r.body).toMatchObject({ source: "csv_import", added: 2, reviewCount: 2 });
    expect(aiCalls).toHaveLength(0);
    expect((await call(c, "GET", "/api/bank")).body.facts.map((f) => [f.kind, f.source, f.confidence])).toEqual([["R1", "csv_import", "needs_review"], ["P", "csv_import", "needs_review"]]);
  });

  it("logs counts only, never resume text", async () => {
    const c = await login("jane@x.com");
    aiReplies.push(EXTRACTION);
    await call(c, "POST", "/api/import", { text: RESUME });
    expect(events("import_started")).toEqual([{ source: "resume_import" }]);
    const [done] = events("import_completed");
    expect(done).toMatchObject({ source: "resume_import", facts: 3, skipped: 0, dropped: 0, roles: 2 });
    expect(JSON.stringify(rows("SELECT properties FROM events"))).not.toMatch(/dashboards|Jane|Acme/);
  });
});

// ---------------------------------------------------------------- AT-1.6
describe("AT-1.6 only confirmed facts are used for tailoring", () => {
  it("facts waiting for review are never sent to the AI or accepted by the validator", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", {
      profile: { name: "Jane" }, roles: [{ id: "R1", title: "Analyst, Acme", dates: "2022" }],
      facts: [{ kind: "R1", text: "Built dashboards for 30 store managers" }, { kind: "R1", text: "Secret pending fact about 99 widgets", confidence: "needs_review" }],
    });
    aiReplies.push({ title: "", company: "", seniority: "unknown", must_have_skills: [], nice_to_have_skills: [], responsibilities: [], keywords: [] }, {
      summary: [{ text: "Built 99 widgets", kind: "claim", facts: ["F2"] }],
      roles: [{ role: "R1", bullets: [{ text: "Built dashboards for 30 store managers", kind: "claim", facts: ["F1"] }, { text: "Made widgets", kind: "claim", facts: ["F2"] }] }],
      projects: [], certifications: [], skills: [], coverage: [] });
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "Analyst job" });
    expect(r.status).toBe(200);
    const sent = JSON.stringify(aiCalls[1]);
    expect(sent).toContain("Built dashboards");
    expect(sent).not.toContain("Secret pending fact");
    // A line citing the pending fact isn't backed by anything, and the fact's text is never revealed.
    expect(r.body.lines.map((l) => [l.status, l.flag_reason, l.fact_ids])).toEqual([["flagged", "no source", []], ["valid", null, ["F1"]], ["flagged", "no source", []]]);
    expect(Object.keys(r.body.facts)).toEqual(["F1"]);
    expect(JSON.stringify(r.body)).not.toContain("Secret pending fact");
  });

  it("with only unreviewed facts, tailoring asks you to confirm some first", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", { facts: [{ kind: "G", text: "Pending", confidence: "needs_review" }] });
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "job" });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/Confirm some facts/);
    expect(aiCalls).toHaveLength(0);
  });

  it("a number added as a metric counts as evidence for tailoring", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", { roles: [{ id: "R1", title: "Analyst, Acme", dates: "2022" }],
      facts: [{ kind: "R1", text: "Improved website traffic", metrics: [{ value: "35", unit: "%", label: "traffic" }] }] });
    expect(evidenceText({ text: "Improved website traffic", metrics: [{ value: "35", unit: "%", label: "traffic" }] })).toBe("Improved website traffic [metrics: 35 % traffic]");
    aiReplies.push({ title: "", company: "", seniority: "unknown", must_have_skills: [], nice_to_have_skills: [], responsibilities: [], keywords: [] }, { summary: [], roles: [{ role: "R1", bullets: [{ text: "Improved website traffic by 35%", kind: "claim", facts: ["F1"] }, { text: "Improved website traffic by 50%", kind: "claim", facts: ["F1"] }] }], projects: [], certifications: [], skills: [], coverage: [] });
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "job" });
    expect(JSON.stringify(aiCalls[1])).toContain("[metrics: 35 % traffic]");
    expect(r.body.lines.map((l) => [l.text, l.status])).toEqual([
      ["Improved website traffic by 35%", "valid"],
      ["Improved website traffic by 50%", "flagged"], // 50% is not in the fact or its metrics
    ]);
  });
});

// ---------------------------------------------------------------- AT-1.10
describe("AT-1.10 versioning and soft delete", () => {
  it("edits bump the version, no-op edits don't, delete hides the fact and keeps its id", async () => {
    const c = await login("jane@x.com");
    const { id } = (await call(c, "POST", "/api/facts", { text: "Built dashboards", kind: "G" })).body;
    expect(id).toBe("F1");
    const get = async () => (await call(c, "GET", "/api/bank")).body.facts.find((f) => f.id === id);
    expect(await get()).toMatchObject({ version: 1, confidence: "confirmed", source: "manual", type: "other" });
    expect((await call(c, "PUT", `/api/facts/${id}`, { text: "Built 4 dashboards", kind: "G" })).body.version).toBe(2);
    expect((await call(c, "PUT", `/api/facts/${id}`, { text: "Built 4 dashboards", kind: "G" })).body.version).toBe(2); // nothing changed
    expect((await call(c, "PUT", `/api/facts/${id}`, { metrics: [{ value: "4", unit: "", label: "dashboards" }] })).body.version).toBe(3);
    expect(await get()).toMatchObject({ text: "Built 4 dashboards", metrics: [{ value: "4", unit: "", label: "dashboards" }], version: 3 });

    expect((await call(c, "DELETE", `/api/facts/${id}`)).status).toBe(200);
    expect(await get()).toBeUndefined();
    expect(rows("SELECT deleted_at FROM facts WHERE id = ?", id)[0].deleted_at).toEqual(expect.any(String));
    expect((await call(c, "PUT", `/api/facts/${id}`, { text: "again", kind: "G" })).status).toBe(404);
    expect((await call(c, "DELETE", `/api/facts/${id}`)).status).toBe(404);
    expect((await call(c, "POST", "/api/facts", { text: "Next", kind: "G" })).body.id).toBe("F2"); // F1 never reused
  });

  it("confirming doesn't change the version", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", { facts: [{ kind: "G", text: "Pending", confidence: "needs_review" }] });
    await call(c, "POST", "/api/facts/confirm", { ids: ["F1"] });
    expect((await call(c, "GET", "/api/bank")).body.facts[0]).toMatchObject({ confidence: "confirmed", version: 1 });
  });

  it("a job whose facts were all deleted can be deleted", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", { roles: [{ id: "R1", title: "Dev", dates: "2020" }], facts: [{ kind: "R1", text: "x" }] });
    expect((await call(c, "DELETE", "/api/roles/R1")).status).toBe(409);
    await call(c, "DELETE", "/api/facts/F1");
    expect((await call(c, "DELETE", "/api/roles/R1")).status).toBe(200);
  });

  it("validates the new fields", async () => {
    const c = await login("jane@x.com");
    const bad = async (body) => (await call(c, "POST", "/api/facts", { text: "x", kind: "G", ...body })).status;
    expect(await bad({ type: "boast" })).toBe(400);
    expect(await bad({ metrics: [{ value: "lots" }] })).toBe(400);
    expect(await bad({ metrics: [{ value: "3 or 4" }] })).toBe(400);
    expect(await bad({ skills: "SQL" })).toBe(400);
    expect(await bad({ evidence_url: "javascript:alert(1)" })).toBe(400);
    expect(await bad({ type: "award", metrics: [{ value: "1st", unit: "", label: "place" }], skills: ["SQL"], evidence_url: "jane.dev/award" })).toBe(200);
  });

  it("jobs can be saved with a separate title and company (and still with the old single line)", async () => {
    const c = await login("jane@x.com");
    await call(c, "POST", "/api/roles", { job_title: "Analyst", org: "Acme", dates: "Mar 2020 – Present" });
    await call(c, "POST", "/api/roles", { title: "Engineer, Beta", dates: "2018 – 2020" });
    const roles = (await call(c, "GET", "/api/bank")).body.roles;
    expect(roles[0]).toMatchObject({ title: "Analyst, Acme", job_title: "Analyst", org: "Acme", start_date: "2020-03", end_date: null });
    expect(roles[1]).toMatchObject({ title: "Engineer, Beta", job_title: "Engineer", org: "Beta", start_date: "2018", end_date: "2020" });
  });

  it("the daily cleanup erases facts deleted more than 90 days ago, and only those", async () => {
    const c = await login("jane@x.com");
    await seedBank(env.DB, "jane@x.com", { facts: [{ kind: "G", text: "old" }, { kind: "G", text: "recent" }, { kind: "G", text: "live" }] });
    const day = 864e5;
    env.DB.raw.prepare("UPDATE facts SET deleted_at = ? WHERE id = 'F1'").run(new Date(Date.now() - 91 * day).toISOString());
    env.DB.raw.prepare("UPDATE facts SET deleted_at = ? WHERE id = 'F2'").run(new Date(Date.now() - 89 * day).toISOString());
    const out = await runCleanup(env);
    expect(out.erasedFacts).toBe(1);
    expect(rows("SELECT id FROM facts ORDER BY seq").map((r) => r.id)).toEqual(["F2", "F3"]);
    void c;
  });
});

// ---------------------------------------------------------------- migration
describe("migration 0006 on existing data", () => {
  it("existing facts become confirmed, manual, version 1, with a type from their kind", async () => {
    const DB = createD1({ before: "0006" });
    DB.raw.exec(`INSERT INTO users (id, email, created_at) VALUES ('u1', 'old@x.com', '2026-01-01');
      INSERT INTO roles (user_id, id, seq, title, dates) VALUES ('u1', 'R1', 1, 'Engineer, Acme', '2020 – 2022');
      INSERT INTO facts (user_id, id, seq, kind, text) VALUES ('u1', 'F1', 1, 'R1', 'a'), ('u1', 'F2', 2, 'P', 'b'), ('u1', 'F3', 3, 'C', 'c'), ('u1', 'F4', 4, 'G', 'd');`);
    DB.migrate();
    expect(DB.raw.prepare("SELECT id, type, source, confidence, version, deleted_at, metrics, skills FROM facts ORDER BY seq").all().map((r) => ({ ...r }))).toEqual([
      { id: "F1", type: "achievement", source: "manual", confidence: "confirmed", version: 1, deleted_at: null, metrics: "[]", skills: "[]" },
      { id: "F2", type: "project", source: "manual", confidence: "confirmed", version: 1, deleted_at: null, metrics: "[]", skills: "[]" },
      { id: "F3", type: "certification", source: "manual", confidence: "confirmed", version: 1, deleted_at: null, metrics: "[]", skills: "[]" },
      { id: "F4", type: "other", source: "manual", confidence: "confirmed", version: 1, deleted_at: null, metrics: "[]", skills: "[]" },
    ]);
    // The old combined title is kept as-is (org NULL) and split for display only.
    expect({ ...DB.raw.prepare("SELECT title, org FROM roles").get() }).toEqual({ title: "Engineer, Acme", org: null });
    const { loadBank } = await import("../src/db.js");
    const bank = await loadBank(DB, "u1");
    expect(bank.roles[0]).toMatchObject({ title: "Engineer, Acme", job_title: "Engineer", org: "Acme" });
    expect(bank.facts).toHaveLength(4);
  });
});

// ---------------------------------------------------------------- AT-X.1
describe("AT-X.1 another user's facts", () => {
  it("every fact route returns 404 for someone else's fact and changes nothing", async () => {
    const a = await login("a@x.com");
    const b = await login("b@x.com");
    await seedBank(env.DB, "a@x.com", { facts: [{ kind: "G", text: "A's fact", confidence: "needs_review" }, { kind: "G", text: "A's second" }] });
    const before = JSON.stringify(rows("SELECT * FROM facts"));
    for (const [method, path, body] of [
      ["PUT", "/api/facts/F1", { text: "hijack", kind: "G" }],
      ["DELETE", "/api/facts/F1"],
      ["POST", "/api/facts/confirm", { ids: ["F1"] }],
      ["POST", "/api/facts/merge", { ids: ["F1", "F2"], text: "hijack" }],
      ["POST", "/api/facts/F1/split", { texts: ["a", "b"] }],
      ["POST", "/api/facts/F1/metrics", { value: "5", unit: "", label: "" }],
      ["POST", "/api/facts/F1/dismiss-nudge"],
    ]) {
      const r = await call(b, method, path, body);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(JSON.stringify(rows("SELECT * FROM facts"))).toBe(before);
    expect((await call(b, "GET", "/api/review")).body).toEqual({ count: 0, groups: [] });
    void a;
  });
});
