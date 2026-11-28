// Frontend pure logic: nudge-once, integrity line, score display, plain text.

import { describe, it, expect } from "vitest";
import { createNudge, integrityLine, formatScore, parseSkills, resumeToText } from "../public/lib.js";

describe("no-number nudge", () => {
  it("nudges once for a fact without numbers, then lets it save", () => {
    const n = createNudge();
    expect(n.check("Led the platform migration")).toBe("nudge");
    expect(n.check("Led the platform migration")).toBe("save");
  });
  it("never nudges when there is a number", () => {
    expect(createNudge().check("Migrated 14 services")).toBe("save");
  });
  it("editing starts a new attempt", () => {
    const n = createNudge();
    n.check("no numbers");
    n.reset();
    expect(n.check("still no numbers")).toBe("nudge");
  });
});

describe("display helpers", () => {
  it("integrity line", () => {
    expect(integrityLine({ verified: 7, reverted: 2, dropped: 1 })).toBe("7 verified · 2 reverted · 1 dropped");
  });
  it("score", () => {
    expect(formatScore(73)).toBe("73%");
    expect(formatScore(null)).toBe("N/A");
  });
  it("skills parsing", () => {
    expect(parseSkills(" Go, Redis\nGo ,, TypeScript ")).toEqual(["Go", "Redis", "TypeScript"]);
  });
  it("plain-text resume, with and without sources", () => {
    const r = {
      identity: { name: "Jane Doe", contact: "jane@x.com", education: [{ text: "BSc CS", dates: "2018" }] },
      summary: [{ text: "Backend engineer.", facts: ["F1"] }],
      roles: [{ id: "R1", title: "Engineer, Acme", dates: "2021 – Present", bullets: [{ text: "Cut latency 40%", facts: ["F1"], reverted: false }] }],
      projects: [], certifications: [], skills: [{ group: "Backend", items: ["Go", "Redis"] }],
    };
    const t = resumeToText(r);
    expect(t).toBe("Jane Doe\njane@x.com\n\nSUMMARY\nBackend engineer.\n\nEXPERIENCE\nEngineer, Acme | 2021 – Present\n- Cut latency 40%\n\nEDUCATION\nBSc CS | 2018\n\nSKILLS\nBackend: Go, Redis\n");
    expect(resumeToText(r, true)).toContain("- Cut latency 40%  [F1]");
  });
});
