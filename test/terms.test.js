// Phase 2a, R4–R5: skill aliases and the term finder.
import { describe, it, expect } from "vitest";
import { makeAliasIndex, canon, mentionsSkill, ALIASES } from "../public/shared/aliases.js";
import { findTerms, isNameLike } from "../public/shared/terms.js";

const aliases = makeAliasIndex();
const terms = (line, extra = {}) => findTerms(line, { aliases, ...extra }).map((t) => `${t.type}:${t.term}`);

describe("R5 skill aliases", () => {
  it("has a useful built-in list (~150 entries)", () => {
    expect(ALIASES.length).toBeGreaterThanOrEqual(150);
  });

  it("AT-2.7 JS = JavaScript; Excel = Microsoft Excel; GA4 = Google Analytics", () => {
    expect(canon("JS", aliases)).toBe("JavaScript");
    expect(canon("javascript", aliases)).toBe("JavaScript");
    expect(mentionsSkill("Wrote JS for the checkout page", "JavaScript", aliases)).toBe(true);
    expect(canon("excel", aliases)).toBe("Microsoft Excel");
    expect(mentionsSkill("Set up GA4 tracking", canon("Google Analytics", aliases), aliases)).toBe(true);
  });

  it("aliases never imply another skill (R5.3)", () => {
    expect(mentionsSkill("Built Excel models", canon("Python", aliases), aliases)).toBe(false);
    expect(mentionsSkill("Built React apps", canon("JavaScript", aliases), aliases)).toBe(false);
  });

  it("names that are ordinary words count only with exact capitals", () => {
    expect(canon("Go", aliases)).toBe("Go");
    expect(canon("go", aliases)).toBe(null);
    expect(mentionsSkill("Let's go to market", "Go", aliases)).toBe(false);
    expect(mentionsSkill("Wrote services in Go", "Go", aliases)).toBe(true);
    expect(mentionsSkill("Built Google dashboards", "Go", aliases)).toBe(false);
    expect(mentionsSkill("Led the R&D team", "R", aliases)).toBe(false);
    expect(mentionsSkill("Presented to the C-suite", "C", aliases)).toBe(false);
    expect(mentionsSkill("Wrote C++ code", "C", aliases)).toBe(false);
    expect(mentionsSkill("Wrote C++ code", "C++", aliases)).toBe(true);
    expect(mentionsSkill("Built it with Node.js", "Node.js", aliases)).toBe(true);
  });

  it("admin entries add to the built-in list (R5.2)", () => {
    const idx = makeAliasIndex([["Microsoft Excel", "Xcel"], ["Grab Food Portal", "GFP"]]);
    expect(canon("Xcel", idx)).toBe("Microsoft Excel");
    expect(canon("Excel", idx)).toBe("Microsoft Excel");
    expect(canon("GFP", idx)).toBe("Grab Food Portal");
  });
});

describe("R4 term finder", () => {
  it("AT-2.6: finds both skills in 'Excel and Python'", () => {
    expect(terms("Built reports in Excel and Python")).toEqual(["skill:Excel", "skill:Python"]);
  });

  it("AT-2.8: an unknown employer mid-sentence is name-like", () => {
    expect(terms("Ran campaigns at Lazada for 3 brands")).toEqual(["name:Lazada"]);
  });

  it("finds the user's own orgs and titles, longest first", () => {
    expect(terms("Promoted to Senior Data Analyst at Acme Pte Ltd", { orgs: ["Acme Pte Ltd", "Acme"], titles: ["Data Analyst", "Senior Data Analyst"] }))
      .toEqual(["title:Senior Data Analyst", "org:Acme Pte Ltd"]);
  });

  it("ignores the first word of a sentence and ordinary capitalised words", () => {
    expect(terms("Led the Finance team through the March close")).toEqual([]);
    expect(terms("Built dashboards. Reduced errors: Cut rework")).toEqual([]);
    expect(terms("Worked with Cross-Functional teams in Singapore")).toEqual([]);
  });

  it("acronyms and letter-digit words are terms anywhere; units and ordinals aren't", () => {
    expect(terms("Moved files to S3 for the B2B team")).toEqual(["name:S3", "name:B2B"]);
    expect(terms("APAC rollout")).toEqual(["name:APAC"]);
    expect(terms("Ran a 10km race, came 2nd, 3x faster")).toEqual([]);
  });

  it("possessives and trailing dots are cleaned", () => {
    expect(terms("Rebuilt Lazada's seller page.")).toEqual(["name:Lazada"]);
  });

  it("isNameLike basics", () => {
    expect(isNameLike("Lazada", false)).toBe(true);
    expect(isNameLike("Lazada", true)).toBe(false);
    expect(isNameLike("Manager", false)).toBe(true); // role words must be sourced
    expect(isNameLike("Marketing", false)).toBe(false);
    expect(isNameLike("2023", false)).toBe(false);
  });
});
