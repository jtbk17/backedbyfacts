// Fact selection (Phase 2b, R13). Deterministic: which confirmed facts go to
// the AI when the bank is large. Small banks are sent whole.

import { mentionsSkill, canon } from "../public/shared/aliases.js";
import { evidenceText } from "../public/shared/quality.js";

export const MAX_FACTS = 60;
const PER_ROLE = 2;
const arr = (v) => (Array.isArray(v) ? v : []);
const STOP = new Set("the and for with our will are this that from into your who can have has able work team use all".split(" "));
const words = (t) => (String(t || "").toLowerCase().match(/[a-z0-9+#]+/g) || []).filter((w) => w.length > 2 && !STOP.has(w));

/**
 * Score = shared words with the requirements + 3 per required skill the fact
 * mentions (alias-aware). The PER_ROLE most recent facts of every role are
 * always kept, so no job is left empty. Returned in bank order.
 */
export function selectFacts(bank, parsed, aliases, limit = MAX_FACTS) {
  const facts = arr(bank.facts);
  if (facts.length <= limit) return facts;
  const reqWords = new Set([
    ...arr(parsed.must_have_skills), ...arr(parsed.nice_to_have_skills),
    ...arr(parsed.responsibilities), ...arr(parsed.keywords),
  ].flatMap(words));
  const skills = [...arr(parsed.must_have_skills), ...arr(parsed.nice_to_have_skills)];
  const score = (f) => {
    const text = `${evidenceText(f)} ${arr(f.skills).join(" ")}`;
    let n = new Set(words(text).filter((w) => reqWords.has(w))).size;
    for (const s of skills) {
      const c = canon(s, aliases);
      if (c ? mentionsSkill(text, c, aliases) : text.toLowerCase().includes(String(s).toLowerCase())) n += 3;
    }
    return n;
  };
  const keep = new Set();
  const byRole = new Map();
  facts.forEach((f, i) => { if (/^R\d+$/.test(f.kind)) byRole.set(f.kind, [...(byRole.get(f.kind) || []), i]); });
  for (const idxs of byRole.values()) for (const i of idxs.slice(-PER_ROLE)) keep.add(i);
  const ranked = facts.map((f, i) => ({ i, s: score(f) })).sort((a, b) => b.s - a.s || a.i - b.i);
  for (const { i } of ranked) { if (keep.size >= limit) break; keep.add(i); }
  return facts.filter((_, i) => keep.has(i));
}
