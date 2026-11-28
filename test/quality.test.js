// Phase 1b pure helpers: vague-fact nudges (AT-1.7) and the strength meter (AT-1.9).

import { describe, it, expect } from "vitest";
import { isVague, isQuantified, strength } from "../public/shared/quality.js";

describe("AT-1.7 'Add a number' nudge", () => {
  it("appears for vague facts and not for quantified ones", () => {
    expect(isVague({ text: "Improved website traffic" })).toBe(true);
    expect(isVague({ text: "Improved website traffic by 35% in 6 months" })).toBe(false);
  });

  it("covers the listed vague verbs, in their common forms", () => {
    for (const t of ["Helped the sales team", "Managed vendor relationships", "Reduces costs for clients", "Streamlined onboarding",
      "Grew the newsletter", "Optimised the build", "optimized queries", "Cut churn", "Saved the team time", "Sped up deploys", "Expanded into Malaysia", "Boosting engagement"]) {
      expect(isVague({ text: t }), t).toBe(true);
    }
  });

  it("doesn't nag facts without a vague verb, or with a metric already", () => {
    expect(isVague({ text: "Built a licence checker for client sites" })).toBe(false);
    expect(isVague({ text: "Improved website traffic", metrics: [{ value: "35", unit: "%", label: "traffic" }] })).toBe(false);
    // Number words ("twenty") aren't recognised as numbers until Phase 2, so this still nudges.
    expect(isVague({ text: "Improved traffic by twenty per cent" })).toBe(true);
    expect(isVague({ text: "Scutter" })).toBe(false); // whole words only
  });
});

describe("AT-1.9 strength meter", () => {
  const facts = (n, withMetrics, extra = {}) => Array.from({ length: n }, (_, i) => ({
    text: i < withMetrics ? `Did ${i + 1} things` : "Did things", type: i % 2 ? "achievement" : "project", confidence: "confirmed", ...extra,
  }));

  it("24 facts, 10 with numbers → '24 facts · 42% quantified' and 'Add 6 more to reach Strong (30+)'", () => {
    const s = strength(facts(24, 10));
    expect(s.summary).toBe("24 facts · 42% quantified");
    expect(s.prompt).toBe("Add 6 more to reach Strong (30+)");
    expect(s.level).toBe("Good");
    expect(s.byType).toEqual({ project: 12, achievement: 12 });
  });

  it("levels: Getting started < 10 ≤ Good < 30 ≤ Strong", () => {
    expect(strength(facts(0, 0))).toMatchObject({ level: "Getting started", summary: "0 facts · 0% quantified", prompt: "Add 10 more to reach Good (10+)" });
    expect(strength(facts(1, 1))).toMatchObject({ summary: "1 fact · 100% quantified", prompt: "Add 9 more to reach Good (10+)" });
    expect(strength(facts(10, 0)).level).toBe("Good");
    expect(strength(facts(30, 30))).toMatchObject({ level: "Strong", next: null });
  });

  it("facts waiting for review aren't counted; metrics count as quantified", () => {
    const s = strength([...facts(5, 0), ...facts(4, 4, { confidence: "needs_review" }), { text: "Improved traffic", metrics: [{ value: "35" }], confidence: "confirmed" }]);
    expect(s.count).toBe(6);
    expect(s.quantified).toBe(1);
    expect(isQuantified({ text: "x", metrics: [{ value: "35" }] })).toBe(true);
  });
});

import { extractNumbers } from "../public/shared/numbers.js";
describe("number scale words (closes the '$2 million' vs '2 semesters' gap)", () => {
  it("applies thousand/million/billion and k/M/B suffixes", () => {
    expect(extractNumbers("Saved the company $2 million")).toEqual(["2000000"]);
    expect(extractNumbers("1.2 million users, 5k runs, $3M, 2bn, 4 thousand")).toEqual(["1200000", "5000", "3000000", "2000000000", "4000"]);
    expect(extractNumbers("1,000 users")).toEqual(extractNumbers("1k users"));
  });
  it("leaves units and glued codes alone", () => {
    expect(extractNumbers("ran 10km, lifted 4kg, B2B sales in Q3, 2 semesters, 5 Ms")).toEqual(["10", "4", "2", "3", "2", "5"]);
    expect(extractNumbers("2 Main St")).toEqual(["2"]);
  });
});
