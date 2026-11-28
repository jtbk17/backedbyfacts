// Phase 1b review API: grouping, confirm (all per group), merge, split, delete,
// nudge metrics (AT-1.5 / AT-1.8 at API level; the browser tests drive the UI).

import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { clearConfigCache } from "../src/config.js";

const ORIGIN = "http://localhost:8787";
let env;

beforeEach(() => {
  clearConfigCache();
  env = { DB: createD1(), DEV_LOGIN: "1", ASSETS: { fetch: async () => new Response("ok") }, AI: { run: async () => { throw new Error("no AI in these tests"); } } };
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
const pending = (kind, text, extra = {}) => ({ kind, text, confidence: "needs_review", source: "resume_import", ...extra });

/** 12 imported facts under review across 2 jobs, a project and other background. */
async function seed12() {
  await seedBank(env.DB, "jane@x.com", {
    roles: [{ id: "R1", title: "Data Analyst", org: "Acme", dates: "2022 – Present" }, { id: "R2", title: "Intern", org: "Beta", dates: "2021" }],
    facts: [
      pending("R1", "Built dashboards for 30 managers", { metrics: [{ value: "30", unit: "", label: "managers" }], skills: ["Tableau"] }),
      pending("R1", "Automated the weekly report", { skills: ["Python"] }),
      pending("R1", "Improved data quality"),
      pending("R1", "Trained 5 new analysts"),
      pending("R1", "Wrote SQL for the finance team and ran the monthly close"),
      pending("R2", "Cleaned 2 years of sales data"),
      pending("R2", "Helped the marketing team"),
      pending("R2", "Presented findings to 3 directors"),
      pending("P", "Built a bus-arrival bot"),
      pending("P", "Kaggle notebook with 200 upvotes"),
      pending("G", "Volunteer tutor"),
      { kind: "G", text: "Already confirmed fact" },
      pending("G", "Speaks Mandarin"),
    ],
  });
}

describe("GET /api/review", () => {
  it("groups facts waiting for review by job (with org and dates), then projects and other", async () => {
    const c = await login("jane@x.com");
    await seed12();
    const r = (await call(c, "GET", "/api/review")).body;
    expect(r.count).toBe(12);
    expect(r.groups.map((g) => [g.kind, g.title, g.org, g.dates, g.facts.length])).toEqual([
      ["R1", "Data Analyst", "Acme", "2022 – Present", 5],
      ["R2", "Intern", "Beta", "2021", 3],
      ["P", "Projects", "", "", 2],
      ["G", "Other background", "", "", 2],
    ]);
    expect(JSON.stringify(r)).not.toContain("Already confirmed fact");
  });
});

describe("confirm", () => {
  it("'Confirm all' on one group confirms only that group", async () => {
    const c = await login("jane@x.com");
    await seed12();
    const r2 = (await call(c, "GET", "/api/review")).body.groups[1];
    const res = await call(c, "POST", "/api/facts/confirm", { ids: r2.facts.map((f) => f.id) });
    expect(res.body).toEqual({ ok: true, count: 3 });
    const after = (await call(c, "GET", "/api/review")).body;
    expect(after.count).toBe(9);
    expect(after.groups.map((g) => g.kind)).toEqual(["R1", "P", "G"]);
    expect(rows("SELECT id FROM facts WHERE kind = 'R2' AND confidence = 'confirmed'")).toHaveLength(3);
    expect(events("fact_confirmed")).toEqual([{ count: 3 }]);
    expect((await call(c, "GET", "/api/me")).body).toMatchObject({ factCount: 4, reviewCount: 9 });
  });

  it("rejects bad id lists and unknown ids without changing anything", async () => {
    const c = await login("jane@x.com");
    await seed12();
    expect((await call(c, "POST", "/api/facts/confirm", { ids: [] })).status).toBe(400);
    expect((await call(c, "POST", "/api/facts/confirm", { ids: "F1" })).status).toBe(400);
    expect((await call(c, "POST", "/api/facts/confirm", { ids: ["F1", "F99"] })).status).toBe(404);
    expect(rows("SELECT id FROM facts WHERE id = 'F1' AND confidence = 'confirmed'")).toHaveLength(0);
  });
});

describe("merge", () => {
  it("merges facts from one group into one confirmed fact; originals are soft-deleted", async () => {
    const c = await login("jane@x.com");
    await seed12();
    const r = await call(c, "POST", "/api/facts/merge", { ids: ["F1", "F2"], text: "Built dashboards for 30 managers and automated the weekly report" });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe("F14");
    const merged = (await call(c, "GET", "/api/bank")).body.facts.find((f) => f.id === "F14");
    expect(merged).toMatchObject({ kind: "R1", confidence: "confirmed", source: "resume_import", version: 1,
      metrics: [{ value: "30", unit: "", label: "managers" }], skills: ["Tableau", "Python"] });
    expect(rows("SELECT id FROM facts WHERE deleted_at IS NOT NULL ORDER BY seq").map((x) => x.id)).toEqual(["F1", "F2"]);
    expect(events("fact_merged")).toEqual([{ count: 2 }]);
  });

  it("won't merge across groups, a single fact, or with empty text", async () => {
    const c = await login("jane@x.com");
    await seed12();
    expect((await call(c, "POST", "/api/facts/merge", { ids: ["F1", "F6"], text: "x" })).body.error.message).toMatch(/same job/);
    expect((await call(c, "POST", "/api/facts/merge", { ids: ["F1"], text: "x" })).status).toBe(400);
    expect((await call(c, "POST", "/api/facts/merge", { ids: ["F1", "F2"], text: "  " })).status).toBe(400);
    expect(rows("SELECT id FROM facts WHERE deleted_at IS NOT NULL")).toHaveLength(0);
  });
});

describe("split", () => {
  it("splits one fact into confirmed facts in the same group, keeping matching metrics/skills", async () => {
    const c = await login("jane@x.com");
    await seed12();
    await call(c, "PUT", "/api/facts/F5", { skills: ["SQL"], metrics: [] });
    const r = await call(c, "POST", "/api/facts/F5/split", { texts: ["Wrote SQL for the finance team", "Ran the monthly close"] });
    expect(r.body.ids).toEqual(["F14", "F15"]);
    const facts = (await call(c, "GET", "/api/bank")).body.facts;
    expect(facts.find((f) => f.id === "F14")).toMatchObject({ kind: "R1", confidence: "confirmed", skills: ["SQL"] });
    expect(facts.find((f) => f.id === "F15")).toMatchObject({ kind: "R1", confidence: "confirmed", skills: [] });
    expect(facts.find((f) => f.id === "F5")).toBeUndefined();
    expect((await call(c, "POST", "/api/facts/F6/split", { texts: ["only one"] })).status).toBe(400);
  });
});

describe("delete from review", () => {
  it("removes the fact from review and the bank (soft delete)", async () => {
    const c = await login("jane@x.com");
    await seed12();
    await call(c, "DELETE", "/api/facts/F13");
    expect((await call(c, "GET", "/api/review")).body.count).toBe(11);
    expect(rows("SELECT deleted_at FROM facts WHERE id = 'F13'")[0].deleted_at).toBeTruthy();
  });
});

describe("AT-1.8 nudge metrics (API)", () => {
  it("saves the typed number as a metric and logs metric_added_via_nudge", async () => {
    const c = await login("jane@x.com");
    await seed12();
    const r = await call(c, "POST", "/api/facts/F3/metrics", { value: "35", unit: "%", label: "fewer errors" });
    expect(r.body.metric).toEqual({ value: "35", unit: "%", label: "fewer errors" });
    const f = (await call(c, "GET", "/api/bank")).body.facts.find((x) => x.id === "F3");
    expect(f).toMatchObject({ metrics: [{ value: "35", unit: "%", label: "fewer errors" }], version: 2, text: "Improved data quality" });
    expect(events("metric_added_via_nudge")).toEqual([{}]);
    expect((await call(c, "POST", "/api/facts/F3/metrics", { value: "about a third" })).status).toBe(400);
  });

  it("dismissing adds nothing and remembers the choice", async () => {
    const c = await login("jane@x.com");
    await seed12();
    await call(c, "POST", "/api/facts/F7/dismiss-nudge");
    const f = (await call(c, "GET", "/api/bank")).body.facts.find((x) => x.id === "F7");
    expect(f).toMatchObject({ metrics: [], nudge_dismissed: true, version: 1 });
    expect(events("nudge_dismissed")).toEqual([{}]);
  });
});

describe("interview facts", () => {
  it("are saved as confirmed with source 'interview'", async () => {
    const c = await login("jane@x.com");
    await call(c, "POST", "/api/facts", { text: "Cut costs by 10%", kind: "G", source: "interview" });
    await call(c, "POST", "/api/facts", { text: "Other", kind: "G", source: "resume_import" }); // can't claim an import
    const facts = (await call(c, "GET", "/api/bank")).body.facts;
    expect(facts.map((f) => [f.source, f.confidence])).toEqual([["interview", "confirmed"], ["manual", "confirmed"]]);
    expect(events("fact_added")).toEqual([{ source: "interview" }, { source: "manual" }]);
  });
});
