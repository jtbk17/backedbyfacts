# Tech

## Stack (as built)

| Layer | What we use |
|---|---|
| Hosting | One **Cloudflare Worker** serves the website (`dist/`, built from `public/`) and the JSON API (`/api/*`) at **backedbyfacts.com** (`www` → 301 to the bare domain; `workers.dev` and preview URLs are off). |
| Database | **Cloudflare D1** (SQLite), database `resume-tailor`, region APAC. Migrations in `migrations/` (`npm run db:local` / `npm run db:remote`). |
| AI | **Claude Haiku 5.5** (Anthropic, official `@anthropic-ai/sdk`, structured JSON output, `ANTHROPIC_API_KEY` secret) first, when `ai_provider` = `anthropic` (env `AI_PROVIDER`, admin-overridable). **Cloudflare Workers AI** (`AI` binding, model from `AI_MODEL`) is the free fallback: used when Claude fails for a request, when there is no key, or when this UTC month's Claude spend ≥ `monthly_budget_usd` (default US$5). All calls go through `src/ai.js` (`generateJson`). |
| Sign-in | Google OAuth + **email sign-in links** sent with **Resend** from `noreply@backedbyfacts.com` (`RESEND_API_KEY` secret, `MAIL_FROM` var). One account per verified email. No passwords. Local-only dev sign-in (`DEV_LOGIN=1` + localhost). |
| Email (company) | `hello@backedbyfacts.com` → Cloudflare Email Routing → owner's Gmail. SPF, DKIM and DMARC (`p=none`) are set. |
| Frontend | Plain HTML/CSS/JS (ES modules, no framework). Bundled and minified by `scripts/build.mjs` (esbuild), which Wrangler runs before every `dev`/`deploy`. All rendering uses `textContent` via `h()`; no `innerHTML`. Strict CSP. |
| Files | Resume PDF/DOCX are read **in the browser** (PDF.js 4.10.38 vendored in `public/vendor/pdfjs`; a built-in .docx reader in `public/files.js`). Files never reach the server; only extracted text does. |
| Export | `.docx` built in the browser (vendored `docx` library) and copy-as-text. |
| Scheduled | Cron `0 3 * * *` UTC runs `src/cleanup.js` (inactive accounts, expired sessions and links, old usage rows). |
| Tests | Vitest in plain Node. The API is tested against the real schema through `test/d1-shim.js` (Node's built-in SQLite). |
| Payments | **None.** Do not add any. |

Secrets live only in Cloudflare (`npx wrangler secret put …`): `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `ADMIN_EMAILS`. Never in `wrangler.toml`, never in chat, never in the repo.

## AI provider report (checked 2026-11-28)

Sources: Cloudflare Workers AI docs: [pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), [limits](https://developers.cloudflare.com/workers-ai/platform/limits/), [JSON mode](https://developers.cloudflare.com/workers-ai/features/json-mode/), [model page](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/), [data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/).

| Question | Answer |
|---|---|
| Provider / model | Cloudflare Workers AI, `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (Meta Llama 3.3 70B, FP8). Configured by the `AI_MODEL` var in `wrangler.toml`; no API key. |
| Plan | **Workers Free.** 10,000 Neurons/day free; "further operations will fail with an error" when exceeded (no billing on Free). Resets **00:00 UTC**. |
| Model price (if on Workers Paid) | 26,668 Neurons ($0.293) per M input tokens; 204,805 Neurons ($2.253) per M output tokens; $0.011 per 1,000 Neurons above the free 10,000/day. |
| Rate limits | Text generation: **300 requests/minute** (default for models that don't require Workers Paid; this model isn't listed as requiring it). Tokens/minute and requests/day: not stated. The real limit is the daily Neuron allocation. |
| Context window | **24,000 tokens.** `max_tokens` defaults to 256, so always set it. |
| Trains on our data? | **No.** "Cloudflare does not use Customer Content processed by Workers AI to train AI models." The page makes no Free/Paid distinction. The model page lists "Zero data retention: Yes". **Not a blocker** for §1 rule 8 / PDPA. |
| Structured JSON | **Supported.** JSON mode (`response_format: { type: "json_schema", json_schema: {…} }`) lists this model, but "Workers AI can't guarantee that the model responds according to the requested JSON Schema" and returns `JSON Mode couldn't be met` on failure, which must be handled. No streaming with JSON mode. Function calling: supported. |
| Quota-exhausted error | Not documented (no code given). `src/ai.js` matches it heuristically (`4006`, "neuron", "quota", "allocation", "rate limit"). |

### Capacity maths (§9)

These per-call sizes are **estimates** until Phase 0's usage logging gives real numbers:

| Call | ~Input tokens | ~Output tokens | ≈ Neurons |
|---|---|---|---|
| Tailor (30 facts + job ad) | 3,500 | 1,500 | **~400** |
| Resume import | 3,000 | 2,000 | **~490** |
| Interview questions | 600 | 250 | ~70 |
| Interview fact | 700 | 120 | ~45 |

- Free allocation: 10,000 Neurons/day, so roughly **25 tailors a day for the whole site**, or about 20 imports. Retries (up to 3 attempts) can triple a call's cost.
- Alert at **80% = 8,000 Neurons**.
- Current caps: `MAX_USERS = 10`, 5 tailors and 20 other AI calls per user per day. The worst case (10 × 5 × 400 + 10 × 20 × ~150) ≈ 50,000 Neurons, **5× the quota**. That's acceptable only because most users won't max out. A global daily guard (Phase 0) stops the site before the provider does.
- On Workers Paid ($5/month), one tailor above the free 10,000 costs ≈ US$0.0044 (≈ SGD 0.006).

## Claude provider report (checked 2026-11-28)

Sources: Anthropic [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (§B "Anthropic may not train models on Customer Content from Services", effective 17 Jun 2025; DPA incorporated by reference, §C), API data retention ([Anthropic Privacy Center](https://privacy.anthropic.com/)), Claude API docs (models, pricing, structured outputs).

| Question | Answer |
|---|---|
| Model | `claude-haiku-5-5` (admin setting `anthropic_model`). |
| Price | US$0.10 per M input tokens, US$0.50 per M output tokens (prompts ≤ 100K). A tailor (~3,500 in / ~1,500 out) ≈ **US$0.0011**; US$5 ≈ 4,500 tailors. |
| Trains on our data? | **No** (Commercial Terms §B). |
| Retention | API inputs/outputs deleted within **30 days**, except usage-policy-flagged content (up to 2 years), feedback we submit (we don't), or legal requirements. |
| Structured JSON | `output_config.format = { type: "json_schema", schema }`; schemas in `src/prompts.js` (`SCHEMAS`). Rules: every object `additionalProperties: false`, all keys required, no min/max constraints, no recursion. Shape checks + `validate.js` still run. |
| Request settings | `thinking: { type: "disabled" }` (allowed at default effort), **no** `temperature`/`top_p`/`top_k` (non-default values → 400 on Haiku 5.5), no assistant prefill, SDK `maxRetries: 0`, 60 s timeout, `baseURL`/`authToken` pinned. |
| Failure handling | Any API error, network error or `stop_reason: "refusal"` → `provider_fallback` event and the same request continues on Workers AI. 401/403/400/402 also trigger a once-a-day "Claude needs attention" email. |
| Budget | Spend = sum of `cost_usd` on `llm_call` events with `provider = anthropic` since the 1st (UTC). Checked before each request, so concurrent requests can overshoot by a few cents. **The owner also sets a hard spend limit in the Anthropic console (Settings → Limits)**, which is the real backstop. Emails at `quota_alert_pct` (80%) and 100%, once per month each. |

## Conventions

- One AI entry point: `src/ai.js`. Nothing else calls `env.AI` or Anthropic.
- Every D1 query on user data filters by `user_id`.
- Errors use one envelope: `{ error: { code, message, field? } }`.
- Untrusted input (resumes, job ads, AI output) is wrapped in tags in prompts and always passes through the validator; it is rendered with `textContent` only.
- Local runs: `npm run dev` (needs `npx wrangler login`; Workers AI is always remote). Deploy: `npm run deploy`.
