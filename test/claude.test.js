// Claude (Anthropic) provider: structured output, cost logging, monthly
// budget with automatic fallback to Workers AI, and budget/problem alerts.
// Claude's API is faked via a stubbed fetch; no real network calls.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { clearConfigCache, getConfig, setConfig } from "../src/config.js";
import { costOf } from "../src/ai.js";
import { SCHEMAS } from "../src/prompts.js";

const ORIGIN = "http://localhost:8787";
const CLAUDE_URL = "https://api.anthropic.com/v1/messages";
const QUESTIONS = { questions: [{ q: "Before and after?", format: "X → Y" }, { q: "Which tools?", format: "A, B" }] };

let env, aiCalls, claudeCalls, claudeImpl, emails;

const claudeMessage = (text, extra = {}) => ({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5",
  content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
  usage: { input_tokens: 1000, output_tokens: 200 }, ...extra,
});
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const claudeError = (status, type) => jsonResponse(status, { type: "error", error: { type, message: "test error" } });

beforeEach(() => {
  clearConfigCache();
  aiCalls = []; claudeCalls = []; emails = [];
  claudeImpl = () => jsonResponse(200, claudeMessage(JSON.stringify(QUESTIONS)));
  env = {
    DB: createD1(), DEV_LOGIN: "1", AI_RETRY_BACKOFF_MS: "0",
    AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test",
    ADMIN_EMAILS: "boss@x.com", ADMIN_ALERT_EMAIL: "alerts@x.com",
    RESEND_API_KEY: "re_test", MAIL_FROM: "Backed by Facts <noreply@backedbyfacts.com>",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { run: async (model, input) => { aiCalls.push({ model, input }); return { response: JSON.stringify(QUESTIONS), usage: { prompt_tokens: 1000, completion_tokens: 200 } }; } },
  };
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (String(url) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
    if (String(url) === CLAUDE_URL) {
      const headers = new Headers(init.headers);
      claudeCalls.push({ body: JSON.parse(init.body), auth: headers.get("x-api-key") || headers.get("authorization") });
      return claudeImpl(claudeCalls.length);
    }
    throw new Error(`unexpected network call: ${url}`);
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function call(cookie, method, path, body) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "cf-connecting-ip": "1.1.1.1" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email) => {
  const res = await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": "1.1.1.1" }, body: JSON.stringify({ email }),
  }), env);
  return res.headers.get("set-cookie").split(";")[0];
};
const events = (name) => env.DB.raw.prepare("SELECT properties FROM events WHERE name = ? ORDER BY id").all(name).map((r) => JSON.parse(r.properties));
const ask = (c) => call(c, "POST", "/api/interview/questions", { note: "made reports faster" });
/** Pretend Claude already cost `usd` this month (or at `when`). */
const seedSpend = (usd, when = new Date().toISOString()) => env.DB.raw
  .prepare("INSERT INTO events (user_id, name, properties, created_at) VALUES (NULL, 'llm_call', ?, ?)")
  .run(JSON.stringify({ provider: "anthropic", outcome: "ok", cost_usd: usd, input_tokens: 0, output_tokens: 0 }), when);

describe("Claude provider", () => {
  it("calls Claude with structured output, no sampling params, and logs billed cost", async () => {
    const c = await login("a@x.com");
    const r = await ask(c);
    expect(r.status).toBe(200);
    expect(r.body.questions).toHaveLength(2);
    expect(aiCalls).toHaveLength(0);
    expect(claudeCalls).toHaveLength(1);
    const req = claudeCalls[0];
    expect(req.auth).toMatch(/^(Bearer )?sk-ant-test$/);
    expect(req.body.model).toBe("claude-haiku-5-5");
    expect(req.body.thinking).toEqual({ type: "disabled" });
    expect(req.body.output_config.format).toEqual({ type: "json_schema", schema: SCHEMAS.questions });
    expect(req.body).not.toHaveProperty("temperature");
    expect(req.body.messages).toEqual([{ role: "user", content: expect.stringContaining("made reports faster") }]);
    expect(req.body.system).toContain("JSON");

    const [log] = events("llm_call");
    expect(log).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", outcome: "ok", input_tokens: 1000, output_tokens: 200, neurons: 0 });
    expect(log.cost_usd).toBeCloseTo((1000 * 0.10 + 200 * 0.50) / 1e6, 9); // US$0.0002
    expect(log.billed_cost_sgd).toBeCloseTo(log.cost_usd * 1.35, 6);
  });

  it("every structured-output schema closes all objects and requires all keys", () => {
    const walk = (s, path) => {
      if (s.type === "object") {
        expect(s.additionalProperties, path).toBe(false);
        expect([...s.required].sort(), path).toEqual(Object.keys(s.properties).sort());
        for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
      }
      if (s.type === "array") walk(s.items, `${path}[]`);
      for (const alt of s.anyOf || []) walk(alt, path);
      for (const bad of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) expect(s, path).not.toHaveProperty(bad);
    };
    for (const [name, schema] of Object.entries(SCHEMAS)) walk(schema, name);
  });

  it("uses Workers AI when no API key is set", async () => {
    delete env.ANTHROPIC_API_KEY;
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(0);
    expect(aiCalls).toHaveLength(1);
    expect(events("llm_call")[0]).toMatchObject({ provider: "workers-ai", billed_cost_sgd: 0 });
  });

  it("ai_provider=workers-ai on the admin page overrides the env default", async () => {
    await setConfig(env, "ai_provider", "workers-ai", null);
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(0);
    expect(aiCalls).toHaveLength(1);
  });

  it("invalid JSON from Claude is retried on Claude, then fails cleanly", async () => {
    claudeImpl = () => jsonResponse(200, claudeMessage("not json"));
    const c = await login("a@x.com");
    const r = await ask(c);
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe("ai_invalid");
    expect(claudeCalls).toHaveLength(3);
    expect(aiCalls).toHaveLength(0);
  });
});

describe("Claude fallback to the free AI", () => {
  for (const [status, type, reason] of [
    [529, "overloaded_error", "overloaded"],
    [429, "rate_limit_error", "rate_limited"],
    [500, "api_error", "server"],
    [401, "authentication_error", "auth"],
    [400, "invalid_request_error", "bad_request"],
  ]) {
    it(`Claude ${status} → same request answered by Workers AI (reason ${reason})`, async () => {
      claudeImpl = () => claudeError(status, type);
      const c = await login("a@x.com");
      const r = await ask(c);
      expect(r.status).toBe(200);
      expect(r.body.questions).toHaveLength(2);
      expect(claudeCalls).toHaveLength(1); // SDK retries are off; no hammering
      expect(aiCalls).toHaveLength(1);
      expect(events("provider_fallback")).toEqual([expect.objectContaining({ provider: "anthropic", reason })]);
      expect(events("llm_call").map((e) => e.provider)).toEqual(["anthropic", "workers-ai"]);
    });
  }

  it("a network failure reaching Claude also falls back", async () => {
    claudeImpl = () => { throw new TypeError("fetch failed"); };
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(events("provider_fallback")[0].reason).toBe("connection");
  });

  it("a Claude refusal falls back", async () => {
    claudeImpl = () => jsonResponse(200, claudeMessage("", { stop_reason: "refusal", content: [] }));
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(events("provider_fallback")[0].reason).toBe("refusal");
    expect(events("llm_call")[0].outcome).toBe("refusal");
  });

  it("key/billing problems email the admin once per day", async () => {
    claudeImpl = () => claudeError(401, "authentication_error");
    const c = await login("a@x.com");
    await ask(c); await ask(c);
    const alerts = emails.filter((e) => e.subject.includes("Claude needs attention"));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain("free Cloudflare AI");
  });
});

describe("Monthly Claude budget (US$5 default)", () => {
  it("default budget is US$5", async () => {
    expect((await getConfig(env)).monthly_budget_usd).toBe(5);
  });

  it("at the budget, Claude is skipped and Workers AI answers", async () => {
    seedSpend(3); seedSpend(2); // US$5 this month
    const c = await login("a@x.com");
    const r = await ask(c);
    expect(r.status).toBe(200);
    expect(claudeCalls).toHaveLength(0);
    expect(aiCalls).toHaveLength(1);
    expect(events("provider_fallback")).toEqual([expect.objectContaining({ reason: "budget" })]);
  });

  it("just under the budget, Claude is still used", async () => {
    seedSpend(4.99);
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(1);
  });

  it("last month's spend doesn't count", async () => {
    const lastMonth = new Date(); lastMonth.setUTCDate(1); lastMonth.setUTCDate(0); // last day of previous month
    seedSpend(50, lastMonth.toISOString());
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(1);
  });

  it("Workers AI spend never counts toward the Claude budget", async () => {
    env.DB.raw.prepare("INSERT INTO events (user_id, name, properties, created_at) VALUES (NULL, 'llm_call', ?, ?)")
      .run(JSON.stringify({ provider: "workers-ai", cost_usd: 99 }), new Date().toISOString());
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(1);
  });

  it("the budget can be changed on the admin page", async () => {
    seedSpend(6);
    await setConfig(env, "monthly_budget_usd", 10, null);
    const c = await login("a@x.com");
    expect((await ask(c)).status).toBe(200);
    expect(claudeCalls).toHaveLength(1);
  });

  it("emails once at 80% of the budget, and once when it's used up", async () => {
    seedSpend(4.1);
    const c = await login("a@x.com");
    await ask(c); await ask(c);
    let budget = emails.filter((e) => e.subject.includes("Claude budget"));
    expect(budget).toHaveLength(1);
    expect(budget[0].subject).toContain("80%");
    expect(budget[0].text).toContain("of the US$5.00 budget");

    seedSpend(1);
    await ask(c); await ask(c);
    budget = emails.filter((e) => e.subject.includes("Claude budget"));
    expect(budget).toHaveLength(2);
    expect(budget[1].subject).toContain("used up");
    expect(budget[1].text).toContain("switched to the free Cloudflare AI");
    expect(aiCalls.length).toBeGreaterThan(0); // and the site kept answering
  });
});

describe("Claude settings and admin view", () => {
  it("rejects bad provider / model / budget values", async () => {
    await expect(setConfig(env, "ai_provider", "openai", null)).rejects.toThrow();
    await expect(setConfig(env, "anthropic_model", "gpt-5", null)).rejects.toThrow();
    await expect(setConfig(env, "monthly_budget_usd", -1, null)).rejects.toThrow();
  });

  it("a saved model_rates keeps the built-in Claude price", async () => {
    await setConfig(env, "model_rates", { "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { neurons_in: 1, neurons_out: 2 } }, null);
    const cfg = await getConfig(env);
    expect(cfg.model_rates["claude-haiku-5-5"]).toEqual({ usd_in: 0.10, usd_out: 0.50 });
    expect(costOf(cfg, "claude-haiku-5-5", { input_tokens: 1e6, output_tokens: 0 }, "anthropic").cost_usd).toBeCloseTo(0.10);
  });

  it("admin summary shows month spend, budget and who is answering", async () => {
    seedSpend(1.25);
    const boss = await login("boss@x.com");
    let s = (await call(boss, "GET", "/api/admin/summary")).body;
    expect(s.claude).toMatchObject({ preferred: "anthropic", active: "anthropic", month_spend_usd: 1.25, monthly_budget_usd: 5, skipped_because: null });
    seedSpend(4);
    clearConfigCache();
    s = (await call(boss, "GET", "/api/admin/summary")).body;
    expect(s.claude).toMatchObject({ active: "workers-ai", skipped_because: "budget" });
  });
});
