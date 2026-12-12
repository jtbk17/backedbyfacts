// Privacy features: contact redaction before AI, export, delete account,
// sign out everywhere, 7-day logins, and the daily cleanup job.

import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { redactContacts, restoreContacts } from "../src/redact.js";
import { runCleanup } from "../src/cleanup.js";
import { seedBank } from "./helpers.js";

const ORIGIN = "http://localhost:8787";
let env, aiCalls, aiReplies;

beforeEach(() => {
  aiCalls = []; aiReplies = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { async run(model, input) { aiCalls.push(input); return { response: JSON.stringify(aiReplies.shift()) }; } },
  };
});

async function call(cookie, method, path, body) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null, headers: res.headers };
}
const login = async (email) => (await call(null, "POST", "/api/auth/dev", { email })).headers.get("set-cookie").split(";")[0];
const rows = (sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const idOf = (email) => env.DB.raw.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
async function seed() {
  const email = env.DB.raw.prepare("SELECT email FROM users ORDER BY rowid DESC LIMIT 1").get().email;
  await seedBank(env.DB, email, {
    profile: { name: "Jane", contact: "jane@x.com" }, roles: [{ id: "R1", title: "Dev", dates: "2020" }],
    education: [{ text: "BSc", dates: "2018" }], facts: [{ kind: "R1", text: "Shipped 3 apps" }], skills: ["Go"],
  });
}

// ---------------------------------------------------------------- redaction
describe("contact details are hidden from the AI during import", () => {
  const resume = [
    "Jane Doe",
    "jane.doe@gmail.com | +65 9123 4567 | linkedin.com/in/janedoe | https://jane.dev",
    "Senior Engineer, Acme (2014 – 2018)",
    "Cut latency by 40% for 1,200,000 users",
  ].join("\n");

  it("redacts emails, phones and links but not years or metrics", () => {
    const { text, values } = redactContacts(resume);
    expect(text).not.toMatch(/jane\.doe@|9123|linkedin|jane\.dev/);
    expect(text).toContain("2014 – 2018");
    expect(text).toContain("1,200,000");
    expect(restoreContacts("[EMAIL_1] · [PHONE_1] · [LINK_1]", values)).toBe("jane.doe@gmail.com · +65 9123 4567 · linkedin.com/in/janedoe");
  });

  it("hides Singapore phone numbers with or without +65, a space or a hyphen", () => {
    for (const p of ["91234567", "9123 4567", "9123-4567", "81234567", "6123 4567", "3123 4567", "+65 9123 4567", "+6591234567",
      "+65-9123-4567", "65 9123 4567", "6591234567", "(65) 9123 4567", "(+65) 9123-4567", "9000 1234"]) {
      for (const line of [p, `Tel: ${p}`, `HP ${p}.`, `Singapore 680123 | ${p} | a@b.com`, `${p}/${p}`, `(${p})`]) {
        const { text, values } = redactContacts(line);
        expect(text.replace("680123", "").replace(/\[\w+\]/g, ""), line).not.toMatch(/\d/);
        expect(restoreContacts(text, values)).toBe(line);
      }
    }
    expect(redactContacts("Tel91234567").text).toBe("Tel[PHONE_1]");
    // A postal code or a year on the next line stays; another country's number is hidden whole.
    expect(redactContacts("Singapore 680123\n91234567\n2014 - 2018").text).toBe("Singapore 680123\n[PHONE_1]\n2014 - 2018");
    expect(redactContacts("+65 9123 4567\n2019 to 2021").text).toBe("[PHONE_1]\n2019 to 2021");
    expect(redactContacts("+61 9876 5432").text).toBe("[PHONE_1]");
  });

  it("leaves years, salaries, postal codes and other numbers alone", () => {
    for (const line of ["2014 – 2018", "2014-2018", "1998 - 2002", "Mar 2019 to Aug 2021", "Salary $6,500 to $8,000", "S$91234567 in sales", "SGD 85000000 budget",
      "S$85,000,000 revenue", "Singapore 680123", "S(389123)", "Grew users from 3000-5000", "6500 - 8000 orders a month", "80000000 rows", "Started 30112024",
      "Student ID TP91234567", "Cut costs by 35%", "1,200,000 users", "8,123,456 page views", "ISO 9001 and ISO 45001", "GPA 3.65/4.00", "Order 9123456", "Intake 2024/2025"]) {
      expect(redactContacts(line).text, line).toBe(line);
    }
  });

  it("end to end: AI never receives them, the user still gets them back", async () => {
    const c = await login("a@x.com");
    aiReplies.push({
      profile: { name: "Jane Doe", contact: "[EMAIL_1] | [PHONE_1] | [LINK_1]" },
      roles: [{ title: "Senior Engineer, Acme", dates: "2014 – 2018" }],
      facts: [{ role: 1, kind: null, text: "Cut latency by 40% for 1,200,000 users" }], skills: [],
    });
    const r = await call(c, "POST", "/api/import", { text: resume });
    const sent = JSON.stringify(aiCalls[0]);
    expect(sent).not.toMatch(/jane\.doe@gmail\.com|9123 4567|linkedin\.com\/in\/janedoe/);
    expect(sent).toContain("[EMAIL_1]");
    expect(r.body).toMatchObject({ added: 1, leftOut: [] }); // restored text still matches the resume
    // The header fields are filled from the hidden values, which the AI never saw.
    expect((await call(c, "GET", "/api/bank")).body.profile).toMatchObject({
      name: "Jane Doe", email: "jane.doe@gmail.com", phone: "+65 9123 4567",
      linkedin_url: "https://linkedin.com/in/janedoe", portfolio_url: "https://jane.dev",
    });
  });

  it("tailoring never sends the name or contact line to the AI", async () => {
    const c = await login("a@x.com");
    await seed(c);
    aiReplies.push({ title: "", company: "", seniority: "unknown", must_have_skills: [], nice_to_have_skills: [], responsibilities: [], keywords: [] }, { summary: [], roles: [] });
    expect((await call(c, "POST", "/api/resumes", { jobDescription: "jd" })).status).toBe(200);
    const sent = JSON.stringify(aiCalls); // both calls: reading the job and writing
    expect(sent).not.toContain("jane@x.com");
    expect(sent).not.toContain("Jane");
  });
});

// ---------------------------------------------------------------- export / delete / sign out
describe("account controls", () => {
  it("download my data returns everything stored, as an attachment", async () => {
    const c = await login("a@x.com");
    await seed(c);
    const r = await call(c, "GET", "/api/account/export");
    expect(r.headers.get("content-disposition")).toMatch(/attachment/);
    expect(r.body.account.email).toBe("a@x.com");
    expect(r.body.facts).toEqual([expect.objectContaining({ id: "F1", kind: "R1", text: "Shipped 3 apps", type: "achievement", metrics: [], skills: [], source: "manual", confidence: "confirmed", version: 1 })]);
    expect(r.body.deletedFacts).toEqual([]);
    expect(r.body.profile.contact).toBe("jane@x.com");
    // A deleted fact is still stored for 90 days, so it's in the export (marked deleted).
    await call(c, "DELETE", "/api/facts/F1");
    const again = (await call(c, "GET", "/api/account/export")).body;
    expect(again.facts).toEqual([]);
    expect(again.deletedFacts).toEqual([expect.objectContaining({ id: "F1", text: "Shipped 3 apps", deleted_at: expect.any(String) })]);
    expect(r.body.activeLogins).toHaveLength(1);
    expect(JSON.stringify(r.body)).not.toMatch(/token_hash|[0-9a-f]{64}/); // no secrets
  });

  it("delete account needs DELETE typed, then erases every row and signs out", async () => {
    const a = await login("a@x.com"), b = await login("b@x.com");
    await seed(a); await seed(b);
    const aId = idOf("a@x.com");
    expect((await call(a, "POST", "/api/account/delete", { confirm: "yes" })).status).toBe(400);
    const r = await call(a, "POST", "/api/account/delete", { confirm: "DELETE" });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/rt_session=;/);
    for (const t of ["profiles", "roles", "education", "facts", "skills", "usage", "sessions"]) {
      expect(rows(`SELECT * FROM ${t} WHERE user_id = ?`, aId)).toEqual([]);
    }
    expect(rows("SELECT * FROM users WHERE id = ?", aId)).toEqual([]);
    expect((await call(a, "GET", "/api/me")).status).toBe(401);
    expect((await call(b, "GET", "/api/bank")).body.facts).toHaveLength(1); // other user untouched
  });

  it("sign out everywhere ends every session of that user only", async () => {
    const a1 = await login("a@x.com"), a2 = await login("a@x.com"), b = await login("b@x.com");
    await call(a1, "POST", "/api/account/logout-all", {});
    expect((await call(a1, "GET", "/api/me")).status).toBe(401);
    expect((await call(a2, "GET", "/api/me")).status).toBe(401);
    expect((await call(b, "GET", "/api/me")).status).toBe(200);
  });

  it("logins last 7 days", async () => {
    const r = await call(null, "POST", "/api/auth/dev", { email: "a@x.com" });
    expect(r.headers.get("set-cookie")).toMatch(/Max-Age=604800/);
  });
});

// ---------------------------------------------------------------- cleanup job
describe("daily cleanup", () => {
  it("deletes inactive accounts, expired logins and old usage; keeps active users", async () => {
    const old = await login("old@x.com"), fresh = await login("fresh@x.com");
    await seed(old); await seed(fresh);
    const day = 864e5, now = Date.now();
    const oldId = idOf("old@x.com"), freshId = idOf("fresh@x.com");
    env.DB.raw.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").run(new Date(now - 400 * day).toISOString(), oldId);
    env.DB.raw.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('x', ?, ?)").run(freshId, new Date(now - day).toISOString());
    env.DB.raw.prepare("INSERT INTO usage (user_id, day, kind, count) VALUES (?, ?, 'ai', 3)").run(freshId, new Date(now - 45 * day).toISOString().slice(0, 10));
    env.DB.raw.prepare("INSERT INTO usage (user_id, day, kind, count) VALUES (?, ?, 'tailor', 1)").run(freshId, new Date(now).toISOString().slice(0, 10));

    const r = await runCleanup(env, now);
    expect(r).toMatchObject({ deletedAccounts: 1, expiredSessions: 1, oldUsageRows: 1, oldLoginLinks: 0 });
    expect(rows("SELECT * FROM facts WHERE user_id = ?", oldId)).toEqual([]);
    expect(rows("SELECT * FROM users WHERE id = ?", oldId)).toEqual([]);
    expect((await call(fresh, "GET", "/api/bank")).body.facts).toHaveLength(1);
    expect(rows("SELECT kind FROM usage WHERE user_id = ?", freshId)).toEqual([{ kind: "tailor" }]);
  });

  it("respects INACTIVE_DAYS", async () => {
    await login("a@x.com");
    env.DB.raw.prepare("UPDATE users SET last_seen_at = ?").run(new Date(Date.now() - 40 * 864e5).toISOString());
    env.INACTIVE_DAYS = "90";
    expect((await runCleanup(env)).deletedAccounts).toBe(0);
    env.INACTIVE_DAYS = "30";
    expect((await runCleanup(env)).deletedAccounts).toBe(1);
  });

  it("activity is recorded so active users are never cleaned up", async () => {
    const c = await login("a@x.com");
    env.DB.raw.prepare("UPDATE users SET last_seen_at = ?").run(new Date(Date.now() - 3 * 864e5).toISOString());
    await call(c, "GET", "/api/me");
    const seen = Date.parse(rows("SELECT last_seen_at FROM users")[0].last_seen_at);
    expect(Date.now() - seen).toBeLessThan(60_000);
  });

  it("the Worker exposes a scheduled() handler for the cron", () => {
    expect(typeof worker.scheduled).toBe("function");
  });
});
