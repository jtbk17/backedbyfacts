// Admin "Users" card: signups, active users, funnel, came-back rate, feature use.
// Totals only; admin accounts excluded; no emails or ids in the response.
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { clearConfigCache } from "../src/config.js";
import { computeUserMetrics } from "../src/user-metrics.js";

const none = { facts: new Set(), tailored: new Set(), downloaded: new Set(), tracker: new Set() };

describe("computeUserMetrics", () => {
  const today = "2026-11-29"; // a Sunday
  const users = [
    { id: "a", created_at: "2026-11-29T03:00:00Z", last_seen_at: "2026-11-29T03:00:00Z" },
    { id: "b", created_at: "2026-11-24T03:00:00Z", last_seen_at: "2026-11-24T03:00:00Z" },
    { id: "c", created_at: "2026-11-10T03:00:00Z", last_seen_at: "2026-11-10T03:00:00Z" },
    { id: "d", created_at: "2026-11-11T03:00:00Z", last_seen_at: "2026-11-11T03:00:00Z" },
    { id: "e", created_at: "2026-09-01T03:00:00Z", last_seen_at: "2026-09-01T03:00:00Z" },
  ];

  it("counts sign-ups and active users over today, 7 and 30 days", () => {
    const m = computeUserMetrics({ users, activity: [{ user_id: "e", day: "2026-11-28" }, { user_id: "zz", day: "2026-11-29" }], reached: none, featureUsers: {}, today });
    expect(m.total).toBe(5);
    expect(m.signups).toEqual({ today: 1, last7: 2, last30: 4 });
    // a (today), b (5 days ago), e (yesterday); "zz" isn't a counted user (e.g. an admin)
    expect(m.active).toEqual({ today: 1, last7: 3, last30: 5 });
  });

  it("funnel: all time and last-30-day sign-ups, each step a subset of the people in that pool", () => {
    const reached = { facts: new Set(["a", "b", "e"]), tailored: new Set(["b", "e"]), downloaded: new Set(["e"]), tracker: new Set(["e", "admin"]) };
    const m = computeUserMetrics({ users, activity: [], reached, featureUsers: {}, today });
    expect(m.funnel.all.map((s) => s.users)).toEqual([5, 3, 2, 1, 1]);
    expect(m.funnel.last30.map((s) => s.users)).toEqual([4, 2, 1, 0, 0]);
    expect(m.funnel.all[0].step).toBe("Signed up");
  });

  it("came back within a week: by sign-up week, only weeks whose 7 days have passed", () => {
    const activity = [
      { user_id: "c", day: "2026-11-12" }, // c came back 2 days after signing up
      { user_id: "d", day: "2026-11-25" }, // d came back, but 14 days later: doesn't count
      { user_id: "b", day: "2026-11-26" }, // b's 7 days aren't over yet: b's week isn't shown
    ];
    const m = computeUserMetrics({ users, activity, reached: none, featureUsers: {}, today });
    expect(m.returning).toEqual([{ week: "2026-11-09", signed_up: 2, came_back: 1 }]);
  });

  it("feature use lists every tracked action, zero when nobody used it", () => {
    const m = computeUserMetrics({ users, activity: [], reached: none, featureUsers: { tailor_completed: 2 }, today });
    expect(m.features.find((f) => f.name === "tailor_completed").users).toBe(2);
    expect(m.features.find((f) => f.name === "outcome_reported").users).toBe(0);
  });
});

describe("GET /api/admin/users", () => {
  const ORIGIN = "http://localhost:8787";
  let env;
  beforeEach(() => {
    clearConfigCache();
    env = { DB: createD1(), DEV_LOGIN: "1", ASSETS: { fetch: async () => new Response("ok") } };
  });
  const login = async (email) => (await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }),
  }), env)).headers.get("set-cookie").split(";")[0];
  const get = async (cookie) => {
    const res = await worker.fetch(new Request(ORIGIN + "/api/admin/users", { headers: { cookie } }), env);
    return { status: res.status, body: await res.json() };
  };

  it("admin only; admin accounts not counted; totals only, no emails or ids", async () => {
    const jane = await login("jane@example.com");
    await login("sam@example.com");
    const boss = await login("boss@example.com");
    env.DB.raw.prepare("UPDATE users SET is_admin = 1 WHERE email = 'boss@example.com'").run();
    expect((await get(jane)).status).toBe(403);
    const r = await get(boss);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(2);
    expect(r.body.signups.today).toBe(2);
    expect(r.body.funnel.all[0]).toEqual({ step: "Signed up", users: 2 });
    expect(JSON.stringify(r.body)).not.toMatch(/example\.com|jane|sam|boss|dev:/);
  });
});
