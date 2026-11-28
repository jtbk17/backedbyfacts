// Phase 0a acceptance tests: verified-email gate, rate limits, usage logging,
// kill switch, alerts, admin role, provider adapter (plan §7 AT-0.x, AT-9.x).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { getConfig, clearConfigCache, CACHE_MS } from "../src/config.js";
import { ALLOWED_PROPS } from "../src/events.js";
import { maybeSendAlerts } from "../src/alerts.js";
import { seedBank as seedBankFor } from "./helpers.js";

const ORIGIN = "http://localhost:8787";
let env, aiCalls, aiImpl, emails;

const QUESTIONS = { questions: [{ q: "Before and after?", format: "X → Y" }, { q: "Which tools?", format: "A, B" }] };

beforeEach(() => {
  clearConfigCache();
  aiCalls = [];
  emails = [];
  aiImpl = async () => ({ response: JSON.stringify(QUESTIONS), usage: { prompt_tokens: 1000, completion_tokens: 200 } });
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0",
    ADMIN_EMAILS: "boss@x.com", ADMIN_ALERT_EMAIL: "alerts@x.com",
    RESEND_API_KEY: "re_test", MAIL_FROM: "Backed by Facts <noreply@backedbyfacts.com>",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { run: async (model, input) => { aiCalls.push({ model, input }); return aiImpl(model, input); } },
  };
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (String(url) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
    throw new Error(`unexpected network call: ${url}`); // AT-X.6: tests never reach a real provider
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function call(cookie, method, path, body, { ip = "1.1.1.1" } = {}) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "cf-connecting-ip": ip },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email, ip) => {
  const res = await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": ip || "1.1.1.1" }, body: JSON.stringify({ email }),
  }), env);
  return res.headers.get("set-cookie").split(";")[0];
};
const events = (name) => env.DB.raw.prepare("SELECT user_id, properties FROM events WHERE name = ? ORDER BY id").all(name)
  .map((r) => ({ user_id: r.user_id, ...JSON.parse(r.properties) }));
const askQuestions = (c, ip) => call(c, "POST", "/api/interview/questions", { note: "made reports faster" }, { ip });
// Seeds the bank of the most recently signed-in user.
const seedBank = () => seedBankFor(env.DB, env.DB.raw.prepare("SELECT email FROM users ORDER BY rowid DESC LIMIT 1").get().email, {
  profile: { name: "Jane", contact: "jane@x.com" }, roles: [{ id: "R1", title: "Dev, Acme", dates: "2020" }],
  education: [], facts: [{ kind: "R1", text: "Shipped 3 apps" }], skills: ["Go"],
});

// ---------------------------------------------------------------- AT-0.1
describe("AT-0.1 verified email required for AI", () => {
  it("unverified accounts are blocked before any AI call or usage log", async () => {
    const c = await login("new@x.com");
    await seedBank(c);
    env.DB.raw.prepare("UPDATE users SET email_verified = 0").run();
    for (const [path, body] of [
      ["/api/import", { text: "My resume" }],
      ["/api/interview/questions", { note: "a note" }],
      ["/api/interview/fact", { note: "a note", answers: [] }],
      ["/api/resumes", { jobDescription: "a job" }],
    ]) {
      const r = await call(c, "POST", path, body);
      expect(r.status).toBe(403);
      expect(r.body.error).toMatchObject({ code: "email_unverified", message: "Please verify your email first." });
    }
    expect(aiCalls).toHaveLength(0);
    expect(events("llm_call")).toHaveLength(0);
    // non-AI features still work
    expect((await call(c, "GET", "/api/bank")).status).toBe(200);
  });

  it("every sign-in marks the email verified", async () => {
    await login("a@x.com");
    expect(env.DB.raw.prepare("SELECT email_verified FROM users").get().email_verified).toBe(1);
  });
});

// ---------------------------------------------------------------- AT-0.2 / AT-0.3
describe("AT-0.2 / AT-0.3 per-minute rate limits on AI endpoints", () => {
  it("11th request from one user within 60 s → 429 + rate_limited event", async () => {
    const c = await login("a@x.com");
    for (let i = 0; i < 10; i++) expect((await askQuestions(c)).status).toBe(200);
    const r = await askQuestions(c);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("rate_limited");
    expect(aiCalls).toHaveLength(10);
    expect(events("rate_limited")).toMatchObject([{ scope: "user", limit: 10, endpoint: "interview_questions" }]);
    // the blocked request didn't use up the daily cap
    expect((await call(c, "GET", "/api/me")).body.usage.ai.used).toBe(10);
  });

  it("three accounts on one IP share the per-IP limit (20/min)", async () => {
    const [a, b, d] = [await login("a@x.com", "9.9.9.9"), await login("b@x.com", "9.9.9.9"), await login("d@x.com", "9.9.9.9")];
    let ok = 0;
    for (let i = 0; i < 7; i++) for (const c of [a, b, d]) if ((await askQuestions(c, "9.9.9.9")).status === 200) ok++;
    expect(ok).toBe(20);
    expect(events("rate_limited").at(-1)).toMatchObject({ scope: "ip" });
    // a different IP is unaffected
    const e = await login("e@x.com", "8.8.8.8");
    expect((await askQuestions(e, "8.8.8.8")).status).toBe(200);
  });

  it("the window is rolling: requests older than 60 s don't count", async () => {
    const c = await login("a@x.com");
    for (let i = 0; i < 10; i++) await askQuestions(c);
    env.DB.raw.prepare("UPDATE ai_requests SET at = at - 61000").run();
    expect((await askQuestions(c)).status).toBe(200);
  });

  it("IPs are stored only as hashes", async () => {
    const c = await login("a@x.com", "203.0.113.9");
    await askQuestions(c, "203.0.113.9");
    const keys = env.DB.raw.prepare("SELECT key FROM ai_requests").all().map((r) => r.key).join(" ");
    expect(keys).not.toContain("203.0.113.9");
  });
});

// ---------------------------------------------------------------- AT-0.4
describe("AT-0.4 every AI call is logged with usage and cost", () => {
  it("logs model, tokens, neurons and cost (> 0) from provider usage", async () => {
    const c = await login("a@x.com");
    await askQuestions(c);
    const [e] = events("llm_call");
    expect(e).toMatchObject({
      endpoint: "interview_questions", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", provider: "workers-ai",
      input_tokens: 1000, output_tokens: 200, tokens_estimated: false, outcome: "ok", attempt: 1, billed_cost_sgd: 0,
    });
    // 1000 × 26,668/M + 200 × 204,805/M = 26.668 + 40.961 = 67.629 neurons
    expect(e.neurons).toBeCloseTo(67.629, 2);
    expect(e.est_cost_sgd).toBeGreaterThan(0);
    expect(e.est_cost_sgd).toBeCloseTo(67.629 * 0.011 / 1000 * 1.35, 6);
  });

  it("estimates tokens when the provider doesn't report usage, and logs failed attempts too", async () => {
    let n = 0;
    aiImpl = async () => (++n === 1 ? { response: "not json at all" } : { response: JSON.stringify(QUESTIONS) });
    const c = await login("a@x.com");
    expect((await askQuestions(c)).status).toBe(200);
    const logs = events("llm_call");
    expect(logs.map((l) => [l.attempt, l.outcome])).toEqual([[1, "invalid_json"], [2, "ok"]]);
    expect(logs[0]).toMatchObject({ tokens_estimated: true });
    expect(logs[0].input_tokens).toBeGreaterThan(0);
  });

  it("billed cost follows the plan: paid → billed = estimated", async () => {
    env.DB.raw.prepare("INSERT INTO app_config (key, value, updated_at) VALUES ('provider_plan', '\"paid\"', 'x')").run();
    const c = await login("a@x.com");
    await askQuestions(c);
    const [e] = events("llm_call");
    expect(e.billed_cost_sgd).toBe(e.est_cost_sgd);
  });
});

// ---------------------------------------------------------------- AT-0.5
describe("AT-0.5 kill switch", () => {
  it("off → every AI endpoint returns the maintenance message with no AI call; on → restored", async () => {
    const admin = await login("boss@x.com");
    const c = await login("a@x.com");
    await seedBank(c);
    expect((await call(admin, "PUT", "/api/admin/config", { key: "generation_enabled", value: false })).status).toBe(200);
    for (const [path, body] of [
      ["/api/import", { text: "My resume" }],
      ["/api/interview/questions", { note: "a note" }],
      ["/api/interview/fact", { note: "a note", answers: [] }],
      ["/api/resumes", { jobDescription: "a job" }],
    ]) {
      const r = await call(c, "POST", path, body);
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe("ai_paused");
    }
    expect(aiCalls).toHaveLength(0);
    expect(events("kill_switch_blocked")).toHaveLength(4);
    expect((await call(c, "GET", "/api/me")).body.aiEnabled).toBe(false);

    await call(admin, "PUT", "/api/admin/config", { key: "generation_enabled", value: true });
    expect((await askQuestions(c)).status).toBe(200);
  });

  it("a change made elsewhere (another isolate) is picked up within the cache window (< 60 s)", async () => {
    const t0 = Date.now();
    expect((await getConfig(env, t0)).generation_enabled).toBe(true);
    env.DB.raw.prepare("INSERT INTO app_config (key, value, updated_at) VALUES ('generation_enabled', 'false', 'x')").run();
    expect((await getConfig(env, t0 + 1000)).generation_enabled).toBe(true); // still cached
    expect(CACHE_MS).toBeLessThanOrEqual(30_000);
    expect((await getConfig(env, t0 + CACHE_MS + 1)).generation_enabled).toBe(false);
  });
});

// ---------------------------------------------------------------- AT-0.6 / AT-9.4
describe("AT-0.6 / AT-9.4 daily alerts — exactly one per day", () => {
  const seedUsage = (props) => env.DB.raw.prepare("INSERT INTO events (user_id, name, properties, created_at) VALUES (NULL, 'llm_call', ?, ?)")
    .run(JSON.stringify(props), new Date().toISOString());

  it("quota alert at 80% of the daily allowance, once", async () => {
    seedUsage({ neurons: 7950, est_cost_sgd: 0.1, billed_cost_sgd: 0 }); // 79.5%
    const c = await login("a@x.com");
    await askQuestions(c); // +67.6 neurons → 80.2%
    await askQuestions(c);
    await askQuestions(c);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toEqual(["alerts@x.com"]);
    expect(emails[0].subject).toMatch(/usage alert/);
  });

  it("concurrent requests still send only one email", async () => {
    seedUsage({ neurons: 9000, est_cost_sgd: 0, billed_cost_sgd: 0 });
    const config = await getConfig(env);
    const sent = await Promise.all([1, 2, 3, 4, 5].map(() => maybeSendAlerts(env, config)));
    expect(sent.flat()).toEqual(["quota"]);
    expect(emails).toHaveLength(1);
  });

  it("paid plan: SGD threshold alert once per day (AT-0.6)", async () => {
    for (const [k, v] of [["provider_plan", "\"paid\""], ["daily_cost_alert_sgd", "5"], ["ai_daily_quota_neurons", "0"]]) {
      env.DB.raw.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, 'x')").run(k, v);
    }
    seedUsage({ neurons: 0, est_cost_sgd: 4.99, billed_cost_sgd: 4.99 });
    const config = await getConfig(env);
    expect(await maybeSendAlerts(env, config)).toEqual([]);
    seedUsage({ neurons: 0, est_cost_sgd: 0.02, billed_cost_sgd: 0.02 }); // 5.01
    expect(await maybeSendAlerts(env, config)).toEqual(["cost"]);
    expect(await maybeSendAlerts(env, config)).toEqual([]);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toMatch(/spend alert/);
  });

  it("site-wide guard: at 100% of the allowance, AI endpoints stop before calling the provider", async () => {
    seedUsage({ neurons: 10000, est_cost_sgd: 0, billed_cost_sgd: 0 });
    const c = await login("a@x.com");
    const r = await askQuestions(c);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("ai_busy_today");
    expect(aiCalls).toHaveLength(0);
    expect(events("provider_quota_hit")).toMatchObject([{ scope: "site" }]);
  });
});

// ---------------------------------------------------------------- AT-0.7
describe("AT-0.7 admin role", () => {
  const ADMIN_ROUTES = [["GET", "/api/admin/summary"], ["GET", "/api/admin/config"], ["PUT", "/api/admin/config", { key: "generation_enabled", value: false }], ["GET", "/api/admin/feedback"]];

  it("non-admins get 403 on every admin route; signed-out gets 401", async () => {
    const c = await login("a@x.com");
    for (const [m, p, b] of ADMIN_ROUTES) {
      expect((await call(c, m, p, b)).status).toBe(403);
      expect((await call(null, m, p, b)).status).toBe(401);
    }
    expect((await getConfig(env)).generation_enabled).toBe(true); // nothing changed
  });

  it("ADMIN_EMAILS grants admin at sign-in, and removing it revokes on next sign-in", async () => {
    const admin = await login("boss@x.com");
    expect((await call(admin, "GET", "/api/me")).body.isAdmin).toBe(true);
    const s = await call(admin, "GET", "/api/admin/summary");
    expect(s.status).toBe(200);
    expect(s.body.ai).toMatchObject({ quota_neurons: 10000 });
    env.ADMIN_EMAILS = "";
    const again = await login("boss@x.com");
    expect((await call(again, "GET", "/api/admin/summary")).status).toBe(403);
  });

  it("config changes are validated and logged", async () => {
    const admin = await login("boss@x.com");
    expect((await call(admin, "PUT", "/api/admin/config", { key: "rate_limit_user_per_min", value: -5 })).status).toBe(400);
    expect((await call(admin, "PUT", "/api/admin/config", { key: "nonsense", value: 1 })).status).toBe(400);
    expect((await call(admin, "PUT", "/api/admin/config", { key: "rate_limit_user_per_min", value: 3 })).status).toBe(200);
    expect(events("admin_config_changed")).toMatchObject([{ key: "rate_limit_user_per_min", old: 10, new: 3 }]);
    const settings = (await call(admin, "GET", "/api/admin/config")).body.settings;
    expect(settings.rate_limit_user_per_min).toBe(3);
  });

  it("plan limits come from AppConfig without a deploy (groundwork for AT-5.2)", async () => {
    const admin = await login("boss@x.com");
    await call(admin, "PUT", "/api/admin/config", { key: "plan_limits", value: { free: { tailor_per_day: 5, ai_per_day: 2 } } });
    const c = await login("a@x.com");
    expect((await askQuestions(c)).status).toBe(200);
    expect((await askQuestions(c)).status).toBe(200);
    const third = await askQuestions(c);
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("daily_limit");
  });
});

// ---------------------------------------------------------------- AT-9.x provider adapter
describe("AT-9.x provider adapter", () => {
  it("AT-9.1 only src/ai.js calls the AI provider", () => {
    const offenders = readdirSync(new URL("../src/", import.meta.url))
      .filter((f) => f.endsWith(".js") && f !== "ai.js")
      .filter((f) => /env\.AI\b(?!_)|\.AI\.run\b/.test(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("AT-9.2 the model comes from configuration (AI_MODEL), no code change", async () => {
    env.AI_MODEL = "@cf/some/other-model";
    const c = await login("a@x.com");
    await askQuestions(c);
    expect(aiCalls[0].model).toBe("@cf/some/other-model");
    expect(events("llm_call")[0].model).toBe("@cf/some/other-model");
  });

  it("AT-9.3 provider 429 → one retry → friendly busy message + provider_quota_hit, daily cap refunded", async () => {
    aiImpl = async () => { throw new Error("429 Too Many Requests"); };
    const c = await login("a@x.com");
    const r = await askQuestions(c);
    expect(r.status).toBe(429);
    expect(r.body.error).toMatchObject({ code: "ai_busy", message: "We're busy right now — try again in a minute." });
    expect(aiCalls).toHaveLength(2); // original + one retry
    expect(events("provider_quota_hit")).toMatchObject([{ scope: "provider_rate" }]);
    expect((await call(c, "GET", "/api/me")).body.usage.ai.used).toBe(0);
    expect(JSON.stringify(r.body)).not.toMatch(/Too Many Requests/); // raw provider errors never shown
  });

  it("provider daily allowance exhausted → busy-today message, no retries", async () => {
    aiImpl = async () => { throw new Error("AiError: 4006: you have used up your daily free allocation of 10,000 neurons"); };
    const c = await login("a@x.com");
    const r = await askQuestions(c);
    expect(r.body.error.code).toBe("ai_busy_today");
    expect(aiCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- events: privacy + anonymisation
describe("event log privacy", () => {
  it("events only use allow-listed keys and never contain emails or user content", async () => {
    const c = await login("secret.person@x.com");
    await seedBank(c);
    await askQuestions(c);
    aiImpl = async () => ({ response: JSON.stringify({ requirements: [], summary: [{ text: "Shipped 3 apps", facts: ["F1"] }], roles: [] }) });
    await call(c, "POST", "/api/resumes", { jobDescription: "Senior role at SecretCorp" });
    const rows = env.DB.raw.prepare("SELECT name, properties FROM events").all();
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(["signed_in", "llm_call", "tailor_completed"]));
    for (const r of rows) {
      for (const k of Object.keys(JSON.parse(r.properties))) expect(ALLOWED_PROPS.has(k)).toBe(true);
      expect(r.properties).not.toMatch(/secret\.person|SecretCorp|Shipped 3 apps/);
    }
  });

  it("deleting an account anonymises its events instead of deleting them", async () => {
    const c = await login("a@x.com");
    await askQuestions(c);
    const before = env.DB.raw.prepare("SELECT COUNT(*) AS n FROM events").get().n;
    expect((await call(c, "POST", "/api/account/delete", { confirm: "DELETE" })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM events").get().n).toBe(before);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM events WHERE user_id IS NOT NULL").get().n).toBe(0);
  });
});
