// Checker helpers (src/validate.js) and a property test of the provenance
// checker: whatever the AI writes, a line marked valid only has numbers that
// are in its cited facts, and always cites at least one real fact.

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { numbersContained, extractLinks, linksContained, makeLeakDetector } from "../src/validate.js";
import { makeContext, checkLine, evidenceOf } from "../src/provenance.js";
import { extractNumbers, unsourcedNumbers } from "../public/shared/numbers.js";

const bank = {
  roles: [
    { id: "R1", job_title: "Senior Engineer", org: "Acme", title: "Senior Engineer, Acme", dates: "2021 – Present", start_date: "2021", end_date: null },
    { id: "R2", job_title: "Engineer", org: "Beta", title: "Engineer, Beta", dates: "2018 – 2021", start_date: "2018", end_date: "2021" },
  ],
  facts: [
    { id: "F1", kind: "R1", text: "Cut checkout latency by 40% using Redis caching" },
    { id: "F2", kind: "R1", text: "Led a team of 5 engineers" },
    { id: "F3", kind: "R2", text: "Built billing service processing 1,200 invoices a day" },
    { id: "F4", kind: "P", text: "Open-source CLI with 300 GitHub stars" },
    { id: "F5", kind: "C", text: "AWS Certified Solutions Architect" },
  ].map((f) => ({ ...f, confidence: "confirmed", version: 1, metrics: [], skills: [], context_org: "" })),
};

describe("number extraction", () => {
  it("normalizes separators, decimals and percents", () => {
    expect(extractNumbers("1,200 items, 3.50x faster, 40% off, 007")).toEqual(["1200", "3.5", "40", "7"]);
  });
  it("counts years as numbers", () => {
    expect(extractNumbers("since 2019")).toEqual(["2019"]);
  });
  it("finds numbers missing from sources", () => {
    expect(unsourcedNumbers("Saved 30% for 2,000 users", ["saved 30 percent", "users"])).toEqual(["2000"]);
  });
  it("numbersContained", () => {
    expect(numbersContained("Cut latency 40%", ["Cut checkout latency by 40%"])).toBe(true);
    expect(numbersContained("Cut latency 60%", ["Cut checkout latency by 40%"])).toBe(false);
  });
});

describe("property: a valid line is always backed", () => {
  it("every valid line's numbers are in its cited facts, and it cites a real fact", () => {
    const ctx = makeContext(bank, { currentYear: 2026 });
    const ids = bank.facts.map((f) => f.id);
    const line = fc.record({
      text: fc.array(fc.oneof(fc.constantFrom("Led", "cut", "latency", "40%", "5", "1,200", "300", "60%", "Kubernetes", "2023", "twenty", "one thousand", "at Lazada", "for Lazada"), fc.nat(5000).map(String)), { minLength: 1, maxLength: 6 }).map((w) => w.join(" ")),
      fact_ids: fc.array(fc.oneof(fc.constantFrom(...ids), fc.constant("F99")), { maxLength: 3 }),
      kind: fc.constantFrom("claim", "boilerplate", "heading"),
      section: fc.constantFrom("summary", "role:R1", "role:R2", "projects", "certifications"),
    });
    fc.assert(fc.property(line, (l) => {
      const r = checkLine(l, ctx);
      if (r.status !== "valid") return;
      if (r.kind === "boilerplate") { expect(extractNumbers(l.text)).toEqual([]); return; }
      expect(r.fact_ids.length).toBeGreaterThan(0);
      const evidence = r.fact_ids.map((id) => evidenceOf(ctx.facts.get(id), ctx));
      for (const n of extractNumbers(l.text)) {
        if (/^(19|20)\d\d$/.test(n)) continue; // years: checked against the job's dates instead
        expect(numbersContained(n, evidence)).toBe(true);
      }
      expect(l.text).not.toMatch(/\bLazada\b/);
    }), { numRuns: 1000 });
  });
});

describe("link and leak detectors", () => {
  const guardText = "Every number in a line must appear in its cited facts. Never add, round or combine numbers. Bullets under role R1 cite only facts tagged";
  it("finds links and emails, not tech names", () => {
    expect(extractLinks("ASP.NET, Node.js, socket.io", false)).toEqual([]);
    expect(extractLinks("visit https://a.b/c, mail x@y.io")).toEqual(["https://a.b/c", "x@y.io"]);
    expect(linksContained("see github.com/jane/cli", ["Built github.com/jane/cli"])).toBe(true);
    expect(linksContained("see evil.com", ["Built github.com/jane/cli"])).toBe(false);
  });
  it("detects copied instructions", () => {
    const leak = makeLeakDetector(guardText);
    expect(leak("Cut checkout latency by 40% using Redis")).toBe(false);
    expect(leak("NEVER add, round, or combine numbers!")).toBe(true);
  });
});
