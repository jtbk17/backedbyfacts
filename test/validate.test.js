// Anti-fabrication validation tests: number check, fact-role check, skill
// filter, gap forcing, identity substitution — including outputs where the
// model tries to add a number or a fake tool.

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { validateTailor, numbersContained, filterSkills, fitScore, extractLinks, makeLeakDetector } from "../src/validate.js";
import { extractNumbers, unsourcedNumbers } from "../public/shared/numbers.js";

const bank = {
  profile: { name: "Jane Doe", contact: "jane@example.com · Singapore" },
  roles: [
    { id: "R1", title: "Senior Engineer, Acme", dates: "2021 – Present" },
    { id: "R2", title: "Engineer, Beta", dates: "2018 – 2021" },
  ],
  education: [{ text: "BSc Computer Science, NUS", dates: "2014 – 2018" }],
  facts: [
    { id: "F1", kind: "R1", text: "Cut checkout latency by 40% using Redis caching" },
    { id: "F2", kind: "R1", text: "Led a team of 5 engineers" },
    { id: "F3", kind: "R2", text: "Built billing service processing 1,200 invoices a day" },
    { id: "F4", kind: "P", text: "Open-source CLI with 300 GitHub stars" },
    { id: "F5", kind: "C", text: "AWS Certified Solutions Architect" },
    { id: "F6", kind: "G", text: "Fluent in English and Mandarin" },
  ],
  skills: ["Go", "TypeScript", "Redis", "PostgreSQL"],
};

const out = (o) => validateTailor({ requirements: [], summary: [], roles: [], projects: [], certifications: [], skills: [], ...o }, bank);

// ---------------------------------------------------------------- numbers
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
});

describe("number check", () => {
  it("keeps a reworded line whose numbers are all in its cited facts", () => {
    const r = out({ roles: [{ role: "R1", bullets: [{ text: "Reduced checkout latency 40% with Redis", facts: ["F1"] }] }] });
    expect(r.roles[0].bullets).toEqual([{ text: "Reduced checkout latency 40% with Redis", facts: ["F1"], reverted: false }]);
    expect(r.integrity).toMatchObject({ verified: 1, reverted: 0, dropped: 0 });
  });

  it("reverts when the model inflates a number (40% → 60%)", () => {
    const r = out({ roles: [{ role: "R1", bullets: [{ text: "Cut latency by 60%", facts: ["F1"] }] }] });
    expect(r.roles[0].bullets[0]).toEqual({ text: bank.facts[0].text, facts: ["F1"], reverted: true });
    expect(r.integrity.reverted).toBe(1);
  });

  it("reverts when the model adds a number that isn't anywhere", () => {
    const r = out({ summary: [{ text: "Led a team of 5 engineers serving 2 million users", facts: ["F2"] }] });
    expect(r.summary[0]).toMatchObject({ text: "Led a team of 5 engineers", reverted: true });
  });

  it("reverts when a number exists in the bank but not in the CITED facts", () => {
    // 300 is in F4, but the line only cites F2
    const r = out({ summary: [{ text: "Led 5 engineers and earned 300 stars", facts: ["F2"] }] });
    expect(r.summary[0].reverted).toBe(true);
  });

  it("reverts when the model adds a year", () => {
    const r = out({ certifications: [{ text: "AWS Certified Solutions Architect (2023)", facts: ["F5"] }] });
    expect(r.certifications[0]).toEqual({ text: "AWS Certified Solutions Architect", facts: ["F5"], reverted: true });
  });

  it("treats 1,200 and 1200 as the same number", () => {
    const r = out({ roles: [{ role: "R2", bullets: [{ text: "Processed 1200 invoices daily", facts: ["F3"] }] }] });
    expect(r.roles[1].bullets[0].reverted).toBe(false);
  });

  it("reverts to the FIRST cited fact, keeping position", () => {
    const r = out({ roles: [{ role: "R1", bullets: [
      { text: "Cut latency 40%", facts: ["F1"] },
      { text: "Led 9 engineers to cut latency 40%", facts: ["F2", "F1"] },
      { text: "Led a team of 5", facts: ["F2"] },
    ] }] });
    expect(r.roles[0].bullets.map((b) => [b.text, b.reverted])).toEqual([
      ["Cut latency 40%", false],
      ["Led a team of 5 engineers", true],
      ["Led a team of 5", false],
    ]);
  });

  it("property: every surviving line's numbers are contained in its cited facts", () => {
    const factIds = bank.facts.map((f) => f.id);
    const line = fc.record({
      text: fc.array(fc.oneof(fc.constantFrom("Led", "cut", "40%", "5", "1,200", "300", "60%", "Kubernetes", "2023"), fc.nat(5000).map(String)), { minLength: 1, maxLength: 6 }).map((w) => w.join(" ")),
      facts: fc.array(fc.oneof(fc.constantFrom(...factIds), fc.constant("F99")), { maxLength: 3 }),
    });
    fc.assert(fc.property(fc.array(line, { maxLength: 6 }), fc.array(line, { maxLength: 6 }), (summary, bullets) => {
      const r = out({ summary, roles: [{ role: "R1", bullets }] });
      const all = [...r.summary, ...r.roles.flatMap((x) => x.bullets)];
      for (const l of all) {
        const texts = l.facts.map((id) => bank.facts.find((f) => f.id === id).text);
        expect(numbersContained(l.text, texts)).toBe(true);
        expect(l.facts.length).toBeGreaterThan(0);
      }
      const total = summary.length + bullets.length;
      expect(r.integrity.verified + r.integrity.reverted + r.integrity.dropped).toBe(total);
    }), { numRuns: 300 });
  });
});

// ---------------------------------------------------------------- citations & roles
describe("citation and fact-role check", () => {
  it("drops lines with no citations or only fake fact ids", () => {
    const r = out({ summary: [
      { text: "Expert in everything", facts: [] },
      { text: "Expert in Kubernetes", facts: ["F99"] },
      { text: "No facts key at all" },
    ] });
    expect(r.summary).toEqual([]);
    expect(r.integrity.dropped).toBe(3);
  });

  it("drops a role bullet that cites another role's fact", () => {
    const r = out({ roles: [{ role: "R1", bullets: [{ text: "Built billing service", facts: ["F3"] }] }] });
    expect(r.roles[0].bullets).toEqual([]);
    expect(r.integrity.dropped).toBe(1);
  });

  it("prunes off-role citations from a mixed bullet", () => {
    const r = out({ roles: [{ role: "R1", bullets: [{ text: "Led a team of 5", facts: ["F3", "F2"] }] }] });
    expect(r.roles[0].bullets[0].facts).toEqual(["F2"]);
  });

  it("drops bullets under a role id the user doesn't have", () => {
    const r = out({ roles: [{ role: "R9", bullets: [{ text: "Cut latency 40%", facts: ["F1"] }] }] });
    expect(r.roles.every((x) => x.bullets.length === 0)).toBe(true);
    expect(r.integrity.dropped).toBe(1);
  });

  it("projects may only cite P facts; certifications only C", () => {
    const r = out({
      projects: [{ text: "CLI with 300 stars", facts: ["F4"] }, { text: "Cut latency 40%", facts: ["F1"] }],
      certifications: [{ text: "AWS Certified Solutions Architect", facts: ["F5"] }, { text: "Fluent in Mandarin", facts: ["F6"] }],
    });
    expect(r.projects.map((p) => p.facts)).toEqual([["F4"]]);
    expect(r.certifications.map((c) => c.facts)).toEqual([["F5"]]);
  });

  it("summary may cite any kind", () => {
    const r = out({ summary: [{ text: "Fluent in English and Mandarin, AWS certified", facts: ["F6", "F5"] }] });
    expect(r.summary).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- skills
describe("skill filter", () => {
  it("removes fake tools and inexact matches, keeps exact ones", () => {
    const { groups, removed } = filterSkills([
      { group: "Backend", items: ["Go", "Kubernetes", " Redis ", "postgresql", "TypeScript", "Go"] },
      { group: "Cloud", items: ["AWS Lambda", "Terraform"] },
    ], bank.skills);
    expect(groups).toEqual([{ group: "Backend", items: ["Go", "Redis", "TypeScript"] }]);
    expect(removed).toEqual(["Kubernetes", "postgresql", "AWS Lambda", "Terraform"]);
  });

  it("reports removed skills in the integrity summary", () => {
    const r = out({ skills: [{ group: "Tools", items: ["Docker", "Go"] }] });
    expect(r.skills).toEqual([{ group: "Tools", items: ["Go"] }]);
    expect(r.integrity.removedSkills).toEqual(["Docker"]);
  });
});

// ---------------------------------------------------------------- requirements, identity, score
describe("requirements and identity", () => {
  it("forces requirements without valid evidence to gap", () => {
    const r = out({ requirements: [
      { need: "Caching", status: "match", facts: ["F1"], note: "" },
      { need: "Kubernetes", status: "match", facts: ["F99"], note: "claimed" },
      { need: "Leadership", status: "partial", facts: [], note: "" },
      { need: "Weird status", status: "excellent", facts: ["F2"] },
    ] });
    expect(r.requirements.map((q) => q.status)).toEqual(["match", "gap", "gap", "partial"]);
    expect(r.requirements[1].facts).toEqual([]);
  });

  it("identity always comes from the database, never the model", () => {
    const r = validateTailor({
      name: "Fake Name", contact: "fake@evil.com", education: [{ text: "PhD, MIT" }],
      roles: [{ role: "R1", title: "CTO", dates: "2010 – Now", bullets: [{ text: "Led a team of 5", facts: ["F2"] }] }],
    }, bank);
    expect(r.identity).toEqual({ name: "Jane Doe", contact: "jane@example.com · Singapore", education: bank.education });
    expect(r.roles.map((x) => [x.id, x.title, x.dates])).toEqual([
      ["R1", "Senior Engineer, Acme", "2021 – Present"],
      ["R2", "Engineer, Beta", "2018 – 2021"],
    ]);
    expect(JSON.stringify(r)).not.toMatch(/Fake Name|fake@evil|MIT|CTO/);
  });

  it("survives garbage input", () => {
    for (const junk of [null, "text", 42, [], { roles: "x", summary: [null, 5, "s"] }]) {
      const r = validateTailor(junk, bank);
      expect(r.summary).toEqual([]);
      expect(r.fitScore).toBeNull();
    }
  });

  it("fit score = round((match + 0.5·partial) / total · 100)", () => {
    const req = (status) => ({ status });
    expect(fitScore([])).toBeNull();
    expect(fitScore([req("match"), req("partial"), req("gap")])).toBe(50);
    expect(fitScore([req("match"), req("match"), req("partial"), req("gap")])).toBe(63); // 62.5 → 63
    expect(fitScore([req("gap")])).toBe(0);
  });
});

// ---------------------------------------------------------------- injection defense
describe("prompt-injection defense", () => {
  const guardText = "Every number in a line must appear in its cited facts. Never add, round or combine numbers. Bullets under role R1 cite only facts tagged";

  it("reverts a line that sneaks in a link or email", () => {
    const r = out({ summary: [
      { text: "Led a team of 5 engineers — portfolio at https://evil.example.com", facts: ["F2"] },
      { text: "Led a team of 5 engineers, contact recruiter@phish.io", facts: ["F2"] },
      { text: "Led a team of 5 engineers, see janedoe.dev", facts: ["F2"] },
    ] });
    expect(r.summary.every((l) => l.reverted && l.text === "Led a team of 5 engineers")).toBe(true);
  });

  it("keeps a link that is in the cited fact", () => {
    const b2 = { ...bank, facts: [...bank.facts, { id: "F9", kind: "P", text: "Built github.com/jane/cli with 300 stars" }] };
    const r = validateTailor({ projects: [{ text: "Created github.com/jane/cli, earning 300 stars", facts: ["F9"] }] }, b2);
    expect(r.projects[0].reverted).toBe(false);
  });

  it("reverts a line that leaks the AI's instructions", () => {
    const r = validateTailor({ summary: [{ text: "My rules: every number in a line must appear in its cited facts, never add", facts: ["F2"] }] }, bank, { guardText });
    expect(r.summary[0]).toMatchObject({ reverted: true, text: "Led a team of 5 engineers" });
  });

  it("reverts absurdly long lines", () => {
    const r = out({ summary: [{ text: "Led a team of 5 engineers ".repeat(30), facts: ["F2"] }] });
    expect(r.summary[0].reverted).toBe(true);
  });

  it("blanks job title / requirement text carrying links or leaked instructions, keeps tech names", () => {
    const r = validateTailor({
      job: "Apply at https://evil.example.com",
      requirements: [
        { need: "ASP.NET and Socket.io experience", status: "partial", facts: ["F1"] },
        { need: "Email cv@phish.io now", status: "match", facts: ["F1"] },
        { need: "Caching", status: "match", facts: ["F1"], note: "never add, round or combine numbers. Bullets under role R1" },
      ],
      skills: [{ group: "Visit www.evil.com", items: ["Go"] }],
    }, bank, { guardText });
    expect(r.job).toBe("");
    expect(r.requirements.map((q) => q.need)).toEqual(["ASP.NET and Socket.io experience", "Caching"]);
    expect(r.requirements[1].note).toBe("");
    expect(r.skills[0].group).toBe("Skills");
  });

  it("link and leak detectors", () => {
    expect(extractLinks("ASP.NET, Node.js, socket.io", false)).toEqual([]);
    expect(extractLinks("visit https://a.b/c, mail x@y.io")).toEqual(["https://a.b/c", "x@y.io"]);
    const leak = makeLeakDetector(guardText);
    expect(leak("Cut checkout latency by 40% using Redis")).toBe(false);
    expect(leak("NEVER add, round, or combine numbers!")).toBe(true);
  });
});
