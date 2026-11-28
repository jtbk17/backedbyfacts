// AI adapter — THE ONLY module that calls an AI provider (plan §9, AT-9.1).
//
// Providers:
//   - "anthropic": Claude (config.anthropic_model, default Haiku 5.5) via the
//     official SDK, with structured JSON output. Paid, so it is capped by
//     config.monthly_budget_usd per UTC month.
//   - "workers-ai": Cloudflare Workers AI (env.AI binding, free daily
//     allowance). Model: env.AI_MODEL (AT-9.2), default Llama 3.3 70B.
//
// config.ai_provider picks the first choice. Claude is skipped when there is
// no ANTHROPIC_API_KEY or this month's budget is used up, and a request that
// Claude can't serve (outage, rate limit, refusal, bad key, no credit) is
// answered by Workers AI instead — users never see a Claude-specific error.
//
// generateJson() parses JSON tolerantly, runs a shape check and retries up to
// 3 attempts. It never returns partial output. Every attempt is logged as an
// `llm_call` event (tokens, Neurons, cost), then usage alerts are checked.

import Anthropic from "@anthropic-ai/sdk";
import { ApiError } from "./http.js";
import { getConfig } from "./config.js";
import { logEvent, anthropicSpendThisMonth } from "./events.js";
import { maybeSendAlerts } from "./alerts.js";

export const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** Pull a JSON object out of a model reply (handles ``` fences and chatter). */
export function parseJsonLoose(reply) {
  if (reply && typeof reply === "object") return reply; // JSON already parsed by the runtime
  if (typeof reply !== "string") return null;
  let s = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  s = s.slice(start, end + 1);
  try { return JSON.parse(s); } catch { return null; }
}

const errText = (err) => String(err && err.message ? err.message : err);
// Daily allowance used up (Workers AI free plan).
const isDailyQuota = (err) => /4006|neuron|daily (free )?allocation|quota/i.test(errText(err));
// Short-term rate limiting by the provider.
const isRateLimited = (err) => /\b429\b|rate.?limit|too many requests/i.test(errText(err));

/** Token usage for one Workers AI call: from the provider if reported, else ⌈chars/4⌉. */
export function usageOf(res, prompt) {
  const u = res && res.usage;
  if (u && Number.isFinite(u.prompt_tokens) && Number.isFinite(u.completion_tokens)) {
    return { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens, tokens_estimated: false };
  }
  const out = res && res.response != null ? (typeof res.response === "string" ? res.response : JSON.stringify(res.response)) : "";
  return {
    input_tokens: Math.ceil(((prompt.system || "").length + (prompt.user || "").length) / 4),
    output_tokens: Math.ceil(out.length / 4),
    tokens_estimated: true,
  };
}

/**
 * Neurons and costs for a call, from the per-model rates in AppConfig.
 * Claude calls are always billed; Workers AI only on a paid plan.
 */
export function costOf(config, model, usage, provider = "workers-ai") {
  const r = (config.model_rates && config.model_rates[model]) || {};
  let neurons = 0;
  let usd = 0;
  if (Number.isFinite(r.neurons_in) || Number.isFinite(r.neurons_out)) {
    neurons = (usage.input_tokens * (r.neurons_in || 0) + usage.output_tokens * (r.neurons_out || 0)) / 1e6;
    usd = (neurons * config.usd_per_1000_neurons) / 1000;
  } else if (Number.isFinite(r.usd_in) || Number.isFinite(r.usd_out)) {
    usd = (usage.input_tokens * (r.usd_in || 0) + usage.output_tokens * (r.usd_out || 0)) / 1e6;
  }
  const est = usd * config.usd_to_sgd;
  const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
  const billed = provider === "anthropic" || config.provider_plan === "paid";
  return {
    neurons: round(neurons, 3),
    cost_usd: round(usd, 7),
    est_cost_sgd: round(est, 6),
    billed_cost_sgd: billed ? round(est, 6) : 0,
  };
}

/** First-choice provider for this request, and why Claude was skipped (if it was). */
export async function chooseProvider(env, config, now = Date.now()) {
  if (config.ai_provider !== "anthropic") return { provider: "workers-ai" };
  if (!env.ANTHROPIC_API_KEY) return { provider: "workers-ai", reason: "no_key" };
  const spend = await anthropicSpendThisMonth(env, now);
  if (spend.usd >= config.monthly_budget_usd) return { provider: "workers-ai", reason: "budget" };
  return { provider: "anthropic" };
}

/** Why a Claude call failed, as a short code for logs and alerts. */
export function anthropicErrorReason(err) {
  if (err instanceof Anthropic.APIConnectionError) return "connection";
  if (!(err instanceof Anthropic.APIError)) return "error";
  const st = err.status;
  if (st === 401 || st === 403) return "auth";
  if (st === 400 || st === 402) return "bad_request"; // incl. "credit balance too low" / spend limit
  if (st === 429) return "rate_limited";
  if (st === 529 || st === 503) return "overloaded";
  if (st >= 500) return "server";
  return "error";
}

async function callAnthropic(env, config, prompt, maxTokens) {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    // Pin these so ambient ANTHROPIC_* environment variables can't redirect calls or swap credentials.
    authToken: null,
    baseURL: "https://api.anthropic.com",
    maxRetries: 0,          // retries and fallback are handled here
    timeout: 60_000,
    fetch: (...args) => globalThis.fetch(...args),
  });
  const params = {
    model: config.anthropic_model,
    max_tokens: maxTokens,
    system: prompt.system,
    messages: [{ role: "user", content: prompt.user }],
    // Extraction/rewriting doesn't need extended reasoning; keeps cost and latency down.
    thinking: { type: "disabled" },
  };
  if (prompt.schema) params.output_config = { format: { type: "json_schema", schema: prompt.schema } };
  const msg = await client.messages.create(params);
  const text = (msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const u = msg.usage || {};
  const usage = Number.isFinite(u.input_tokens) && Number.isFinite(u.output_tokens)
    ? { input_tokens: u.input_tokens, output_tokens: u.output_tokens, tokens_estimated: false }
    : { input_tokens: Math.ceil(((prompt.system || "").length + (prompt.user || "").length) / 4), output_tokens: Math.ceil(text.length / 4), tokens_estimated: true };
  return { text, usage, stopReason: msg.stop_reason };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param env      Worker env (env.AI, env.ANTHROPIC_API_KEY, optional env.AI_MODEL)
 * @param prompt   { system, user, schema? }
 * @param check    (parsed) => normalized value; throw to reject the shape
 * @param opts     { maxTokens, failMessage, endpoint, userId, ctx, config, sleep, backoffMs }
 */
export async function generateJson(env, prompt, check, opts = {}) {
  const {
    maxTokens = 2048,
    failMessage = "The AI returned an unusable answer. Please try again.",
    endpoint = "unknown", userId = null, ctx = null,
    sleep = sleepMs,
  } = opts;
  const backoffMs = opts.backoffMs ?? (Number.isFinite(Number(env.AI_RETRY_BACKOFF_MS)) ? Number(env.AI_RETRY_BACKOFF_MS) : 1500);
  const config = opts.config || await getConfig(env);
  const hasWorkersAi = !!(env.AI && typeof env.AI.run === "function");
  const writes = [];

  let { provider, reason: skipReason } = await chooseProvider(env, config);
  if (skipReason === "budget") writes.push(logEvent(env, null, userId, "provider_fallback", { endpoint, provider: "anthropic", reason: "budget" }));
  if (provider === "workers-ai" && !hasWorkersAi) {
    throw new ApiError(503, "ai_unavailable", "AI is not configured for this deployment.");
  }
  const workersModel = env.AI_MODEL || DEFAULT_MODEL;
  const modelOf = (p) => (p === "anthropic" ? config.anthropic_model : workersModel);

  const record = (attempt, outcome, usage, p = provider) => {
    const u = usage || { input_tokens: 0, output_tokens: 0, tokens_estimated: true };
    writes.push(logEvent(env, null, userId, "llm_call", {
      endpoint, model: modelOf(p), provider: p, attempt, outcome, ...u, ...costOf(config, modelOf(p), u, p),
    }));
  };
  const finish = () => {
    // After the call: flush the usage events, then check the alerts.
    const done = Promise.all(writes).then(() => maybeSendAlerts(env, config)).catch((e) => console.log("[ai] post-call", e && e.message));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(done);
    else return done;
  };
  // Claude couldn't serve this request: switch to Workers AI for the rest of it.
  const fallBack = (reason) => {
    writes.push(logEvent(env, null, userId, "provider_fallback", { endpoint, provider: "anthropic", reason }));
    if (!hasWorkersAi) throw new ApiError(502, "ai_error", "The AI service is unavailable right now. Please try again.");
    provider = "workers-ai";
  };

  let rateRetried = false;
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      let reply, usage;
      if (provider === "anthropic") {
        let res;
        try {
          res = await callAnthropic(env, config, prompt, maxTokens);
        } catch (err) {
          const reason = anthropicErrorReason(err);
          console.log("[ai] claude failed:", reason, err && err.status);
          record(attempt, reason === "rate_limited" ? "rate_limited" : "provider_error", null);
          fallBack(reason);
          attempt--; // the fallback gets a full set of attempts
          continue;
        }
        if (res.stopReason === "refusal") {
          record(attempt, "refusal", res.usage);
          fallBack("refusal");
          attempt--;
          continue;
        }
        reply = res.text;
        usage = res.usage;
      } else {
        let res;
        try {
          res = await env.AI.run(workersModel, {
            messages: [
              { role: "system", content: prompt.system },
              { role: "user", content: prompt.user },
            ],
            max_tokens: maxTokens,
            temperature: 0.2,
          });
        } catch (err) {
          if (isDailyQuota(err)) {
            record(attempt, "quota", null);
            writes.push(logEvent(env, null, userId, "provider_quota_hit", { endpoint, scope: "provider" }));
            throw new ApiError(429, "ai_busy_today", "We've hit today's AI limit. Please try again tomorrow (it resets at 8am Singapore time).");
          }
          if (isRateLimited(err)) {
            record(attempt, "rate_limited", null);
            if (!rateRetried) { rateRetried = true; await sleep(backoffMs); attempt--; continue; } // one retry, not counted as an attempt
            writes.push(logEvent(env, null, userId, "provider_quota_hit", { endpoint, scope: "provider_rate" }));
            throw new ApiError(429, "ai_busy", "We're busy right now — try again in a minute.");
          }
          record(attempt, "provider_error", null);
          if (attempt === 3) throw new ApiError(502, "ai_error", "The AI service is unavailable right now. Please try again.");
          continue;
        }
        reply = res && res.response;
        usage = usageOf(res, prompt);
      }
      const parsed = parseJsonLoose(reply);
      if (parsed !== null) {
        try {
          const value = check(parsed);
          record(attempt, "ok", usage);
          return value;
        } catch { /* wrong shape → retry */ }
      }
      record(attempt, "invalid_json", usage);
    }
    throw new ApiError(502, "ai_invalid", failMessage);
  } finally {
    await finish();
  }
}
