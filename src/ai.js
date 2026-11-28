// AI adapter — THE ONLY module that calls the AI provider (plan §9, AT-9.1).
//
// Today's provider: Cloudflare Workers AI (env.AI binding, no API key).
// Model: env.AI_MODEL (AT-9.2), default Llama 3.3 70B fp8-fast.
//
// generateJson() asks for JSON, parses it tolerantly, runs a shape check and
// retries up to 3 attempts. It never returns partial output. Every attempt is
// logged as an `llm_call` event (tokens, Neurons, estimated cost), and the
// daily usage alert is checked afterwards.

import { ApiError } from "./http.js";
import { getConfig } from "./config.js";
import { logEvent } from "./events.js";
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

/** Token usage for one call: from the provider if reported, else ⌈chars/4⌉. */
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

/** Neurons and costs for a call, from the per-model rates in AppConfig. */
export function costOf(config, model, usage) {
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
  return {
    neurons: round(neurons, 3),
    est_cost_sgd: round(est, 6),
    billed_cost_sgd: config.provider_plan === "paid" ? round(est, 6) : 0,
  };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param env      Worker env (env.AI, optional env.AI_MODEL)
 * @param prompt   { system, user }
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
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new ApiError(503, "ai_unavailable", "AI is not configured for this deployment.");
  }
  const config = opts.config || await getConfig(env);
  const model = env.AI_MODEL || DEFAULT_MODEL;
  const writes = [];
  const record = (attempt, outcome, res) => {
    const usage = usageOf(res, prompt);
    writes.push(logEvent(env, null, userId, "llm_call", {
      endpoint, model, provider: "workers-ai", attempt, outcome, ...usage, ...costOf(config, model, usage),
    }));
  };
  const finish = () => {
    // After the call: flush the usage events, then check the daily alert.
    const done = Promise.all(writes).then(() => maybeSendAlerts(env, config)).catch((e) => console.log("[ai] post-call", e && e.message));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(done);
    else return done;
  };

  let rateRetried = false;
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      let res;
      try {
        res = await env.AI.run(model, {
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
      const parsed = parseJsonLoose(res && res.response);
      if (parsed !== null) {
        try {
          const value = check(parsed);
          record(attempt, "ok", res);
          return value;
        } catch { /* wrong shape → retry */ }
      }
      record(attempt, "invalid_json", res);
    }
    throw new ApiError(502, "ai_invalid", failMessage);
  } finally {
    await finish();
  }
}
