// Phase 2a: sourced_pct (AT-2.12), stale lines (AT-2.18 [U]), match score (AT-2.20).
import { describe, it, expect } from "vitest";
import { makeContext, checkResume, sourcedPct, showSourcedBadge, markStale, recheckLines } from "../src/provenance.js";
import { scoreFromCoverage, matchScore, WEIGHTS } from "../src/match.js";

const claim = (status) => ({ kind: "claim", status });

describe("AT-2.12 sourced_pct", () => {
  it("8 valid, 1 flagged, 1 override → 80, no badge", () => {
    const lines = [...Array(8).fill(claim("valid")), claim("flagged"), claim("user_override")];
    expect(sourcedPct(lines)).toBe(80);
    expect(showSourcedBadge(lines)).toBe(false);
  });

  it("stale lines don't count; boilerplate is ignored; badge only at 100", () => {
    expect(sourcedPct([claim("valid"), claim("stale"), claim("valid")])).toBe(66);
    const clean = [claim("valid"), claim("valid"), { kind: "boilerplate", status: "valid" }];
    expect(sourcedPct(clean)).toBe(100);
    expect(showSourcedBadge(clean)).toBe(true);
    expect(sourcedPct([{ kind: "boilerplate", status: "valid" }])).toBe(null);
    expect(showSourcedBadge([])).toBe(false);
  });
});

describe("AT-2.18 [U] stale lines", () => {
  const roles = [{ id: "R1", job_title: "Analyst", org: "Acme", start_date: "2022", end_date: null }];
  const f = (id, text, version = 1) => ({ id, kind: "R1", text, version, confidence: "confirmed", metrics: [], skills: [] });
  const bank0 = { roles, facts: [f("F1", "Built 30 dashboards"), f("F2", "Trained 5 analysts")] };
  const lines0 = checkResume([
    { id: "L1", kind: "claim", text: "Built 30 dashboards", fact_ids: ["F1"], section: "role:R1" },
    { id: "L2", kind: "claim", text: "Trained 5 analysts", fact_ids: ["F2"], section: "role:R1" },
    { id: "L3", kind: "claim", text: "Trained 5 analysts and built 30 dashboards", fact_ids: ["F1", "F2"], section: "role:R1" },
  ], makeContext(bank0));

  it("editing a cited fact marks only the lines that cite it", () => {
    expect(lines0.map((l) => l.status)).toEqual(["valid", "valid", "valid"]);
    const ctx1 = makeContext({ roles, facts: [f("F1", "Built 30 dashboards for 12 teams", 2), f("F2", "Trained 5 analysts")] });
    const { lines, changed } = markStale(lines0, ctx1);
    expect(lines.map((l) => l.status)).toEqual(["stale", "valid", "stale"]);
    expect(changed).toEqual(["L1", "L3"]);
  });

  it("Re-check makes them valid again, or flagged if the evidence went away", () => {
    const ctx2 = makeContext({ roles, facts: [f("F1", "Built 25 dashboards", 2), f("F2", "Trained 5 analysts")] });
    const rechecked = recheckLines(markStale(lines0, ctx2).lines, ctx2);
    expect(rechecked.map((l) => [l.status, l.flag_reason])).toEqual([["flagged", "number not in source"], ["valid", null], ["flagged", "number not in source"]]);
    const ctx3 = makeContext({ roles, facts: [f("F1", "Built 30 dashboards quickly", 2), f("F2", "Trained 5 analysts")] });
    const ok = recheckLines(markStale(lines0, ctx3).lines, ctx3);
    expect(ok.map((l) => l.status)).toEqual(["valid", "valid", "valid"]);
    expect(ok[0].fact_versions).toEqual([2]);
  });

  it("deleting or un-confirming a fact makes its lines stale; overrides go stale too", () => {
    const overridden = lines0.map((l) => (l.id === "L2" ? { ...l, status: "user_override" } : l));
    const ctx = makeContext({ roles, facts: [f("F1", "Built 30 dashboards")] }); // F2 deleted
    expect(markStale(overridden, ctx).lines.map((l) => l.status)).toEqual(["valid", "stale", "stale"]);
  });
});

describe("AT-2.20 match score", () => {
  it("4/5 must-haves, 3/6 responsibilities, 1/2 nice-to-haves → 65", () => {
    expect(scoreFromCoverage({ must: [4, 5], responsibilities: [3, 6], nice: [1, 2] }).score).toBe(65);
    expect(WEIGHTS).toEqual({ must: 50, responsibilities: 30, nice: 20 });
  });

  it("no nice-to-haves → weights 62.5 / 37.5", () => {
    const r = scoreFromCoverage({ must: [4, 5], responsibilities: [3, 6], nice: [0, 0] });
    expect(r.weights).toEqual({ must: 62.5, responsibilities: 37.5 });
    expect(r.score).toBe(Math.round(62.5 * 0.8 + 37.5 * 0.5)); // 69
  });

  it("no requirements → no score; one category → it carries all the weight", () => {
    expect(scoreFromCoverage({}).score).toBe(null);
    expect(scoreFromCoverage({ must: [1, 4] }).score).toBe(25);
  });

  it("skills are checked in code (alias-aware, facts + skills list); responsibilities need a valid line", () => {
    const roles = [{ id: "R1", job_title: "Marketer", org: "Acme", start_date: "2022", end_date: null }];
    const facts = [
      { id: "F1", kind: "R1", text: "Set up GA4 dashboards", version: 1, confidence: "confirmed", metrics: [], skills: [] },
      { id: "F2", kind: "R1", text: "Ran the weekly sales meeting", version: 1, confidence: "confirmed", metrics: [], skills: [] },
    ];
    const ctx = makeContext({ roles, facts });
    const parsed = {
      must_have_skills: ["Google Analytics", "Python", "Excel"],
      responsibilities: ["Report on marketing performance", "Lead sales meetings"],
      nice_to_have_skills: ["Figma"],
    };
    const r = matchScore(parsed, ctx, {
      skills: ["Microsoft Excel"],
      lines: [{ kind: "claim", status: "valid", fact_ids: ["F1"] }, { kind: "claim", status: "flagged", fact_ids: ["F2"] }],
      coverage: [{ responsibility: "Report on marketing performance", fact_ids: ["F1"] }, { responsibility: "Lead sales meetings", fact_ids: ["F2"] }, { responsibility: "Made up", fact_ids: ["F9"] }],
      knownGaps: ["Python"],
    });
    expect(r.categories.must).toEqual({ matched: ["Google Analytics", "Excel"], missing: [{ need: "Python", known_gap: true }] });
    // F2 is only used by a flagged line, so "Lead sales meetings" isn't covered.
    expect(r.categories.responsibilities.matched).toEqual(["Report on marketing performance"]);
    expect(r.categories.nice.missing).toEqual([{ need: "Figma", known_gap: false }]);
    expect(r.score).toBe(Math.round(50 * (2 / 3) + 30 * (1 / 2) + 20 * 0)); // 48
  });
});

describe("skill requirements that are phrases (owner feedback 2026-11-29)", () => {
  const roles = [{ id: "R1", job_title: "SEO Specialist", org: "WK Consults", start_date: "2022", end_date: null }];
  const ctx = makeContext({ roles, facts: [{ id: "F1", kind: "R1", text: "Wrote landing page copy", version: 1, confidence: "confirmed", metrics: [], skills: [] }] });
  const m = (must) => matchScore({ must_have_skills: must }, ctx, {}).categories.must;
  it("a known skill inside a phrase counts when it's in the facts (here: the job title)", () => {
    expect(m(["SEO fundamentals"]).matched).toEqual(["SEO fundamentals"]);
  });
  it("every known skill in the phrase must be there", () => {
    expect(m(["Google SEM / SEO"]).missing.map((x) => x.need)).toEqual(["Google SEM / SEO"]);
  });
  it("a phrase with no known skill still needs the phrase itself", () => {
    expect(m(["stakeholder management"]).missing.map((x) => x.need)).toEqual(["stakeholder management"]);
  });
});
