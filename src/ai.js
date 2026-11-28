// AI client — Cloudflare Workers AI (free tier, no API key; runs via the
// AI binding, so nothing is ever exposed to the browser).
//
// generateJson() asks for JSON, parses it tolerantly, runs a shape check, and
// retries up to 3 attempts total. It never returns partial output: either a
// value that passed the shape check, or an ApiError.

import { ApiError } from "./http.js";

const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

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

function isQuotaError(err) {
  const m = String(err && err.message ? err.message : err);
  return /4006|neuron|quota|daily (free )?allocation|rate.?limit/i.test(m);
}

/**
 * @param env      Worker env (uses env.AI and optional env.AI_MODEL)
 * @param prompt   { system, user }
 * @param check    (parsed) => normalized value; throw to reject the shape
 * @param opts     { maxTokens, failMessage }
 */
export async function generateJson(env, prompt, check, opts = {}) {
  const { maxTokens = 2048, failMessage = "The AI returned an unusable answer. Please try again." } = opts;
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new ApiError(503, "ai_unavailable", "AI is not configured for this deployment.");
  }
  const model = env.AI_MODEL || DEFAULT_MODEL;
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
      if (isQuotaError(err)) {
        throw new ApiError(429, "ai_quota", "The free daily AI allowance for this app is used up. Please try again tomorrow.");
      }
      if (attempt === 3) throw new ApiError(502, "ai_error", "The AI service is unavailable right now. Please try again.");
      continue;
    }
    const parsed = parseJsonLoose(res && res.response);
    if (parsed === null) continue;
    try {
      return check(parsed);
    } catch {
      // wrong shape → retry
    }
  }
  throw new ApiError(502, "ai_invalid", failMessage);
}
