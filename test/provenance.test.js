// Phase 2a: the provenance checker, fed hand-written "bad" AI lines.
// AT-2.1 to AT-2.11. No AI, no network, no database.
import { describe, it, expect } from "vitest";
import { makeContext, checkLine, checkResume } from "../src/provenance.js";

const role = (id, job_title, org, start_date, end_date, dates) => ({ id, job_title, org, title: `${job_title}, ${org}`, start_date, end_date, dates: dates || `${start_date} – ${end_date || "Present"}` });
const fact = (id, kind, text, extra = {}) => ({ id, kind, text, confidence: "confirmed", version: 1, metrics: [], skills: [], context_org: "", ...extra });

// Jane's confirmed, live facts (what loadBank(..., {forTailoring:true}) returns).
const bank = {
  roles: [
    role("R1", "Growth Marketer", "Shopee", "2023", "2024"),
    role("R2", "Analyst", "WK Consult", "2020", "2022"),
  ],
  facts: [
    fact("F1", "R1", "Grew organic traffic ~20% with an SEO content plan"),
    fact("F2", "R1", "Built weekly reports in Excel for 1,000 sellers"),
    fact("F3", "R2", "Wrote JS to automate client invoices"),
    fact("F4", "R2", "Cleaned survey data for 12 clients", { metrics: [{ value: "40", unit: "%", label: "less rework" }] }),
    fact("F5", "P", "Built a bus-arrival Telegram bot in Python in 2019"),
    fact("F6", "R1", "Ran campaigns", { skills: ["Google Analytics"] }),
  ],
};
const ctx = makeContext(bank, { currentYear: 2026 });
const check = (text, fact_ids, extra = {}) => checkLine({ text, kind: "claim", fact_ids, section: "summary", ...extra }, ctx);
const reason = (...a) => { const r = check(...a); return r.status === "valid" ? "valid" : `${r.flag_reason}${r.flag_detail ? `: ${r.flag_detail}` : ""}`; };

describe("R2 source — AT-2.1, 2.2, 2.3", () => {
  it("AT-2.1 a claim with no fact_ids is flagged 'no source'", () => {
    expect(reason("Grew traffic ~20%", [])).toBe("no source");
    expect(reason("Grew traffic ~20%", undefined)).toBe("no source");
  });

  it("AT-2.2 another user's fact id is treated as missing and never revealed", () => {
    // Bob's F1 isn't in Jane's context at all; an unknown id is all the checker can see.
    const r = check("Grew traffic ~20%", ["F99"]);
    expect(r).toMatchObject({ status: "flagged", flag_reason: "no source", fact_ids: [] });
    expect(JSON.stringify(r)).not.toMatch(/F99/);
  });

  it("AT-2.3 deleted and needs_review facts are not sources", () => {
    const c = makeContext({ ...bank, facts: [...bank.facts, fact("F7", "R1", "Pending fact 5", { confidence: "needs_review" })] });
    expect(checkLine({ text: "Pending fact 5", kind: "claim", fact_ids: ["F7"], section: "summary" }, c).flag_reason).toBe("no source");
    // Deleted facts are never loaded (loadBank filters deleted_at), so they're unknown ids.
    expect(reason("Grew traffic ~20%", ["F404"])).toBe("no source");
  });

  it("a mix of real and unknown ids keeps only the real ones", () => {
    expect(check("Grew organic traffic about 20%", ["F1", "F99"])).toMatchObject({ status: "valid", fact_ids: ["F1"], fact_versions: [1] });
  });
});

describe("R3 numbers — AT-2.4, 2.5", () => {
  it("AT-2.4 ~20% → 25% flagged; 'about 20 per cent' valid", () => {
    expect(reason("Grew organic traffic 25%", ["F1"])).toBe("number not in source: 25");
    expect(reason("Grew organic traffic by about 20 per cent", ["F1"])).toBe("valid");
  });

  it("AT-2.5 1,000 ↔ 1k ↔ one thousand; 1,500 flagged", () => {
    expect(reason("Built Excel reports for 1k sellers", ["F2"])).toBe("valid");
    expect(reason("Built Excel reports for one thousand sellers", ["F2"])).toBe("valid");
    expect(reason("Built Excel reports for 1,500 sellers", ["F2"])).toBe("number not in source: 1,500");
  });

  it("metrics count as evidence; numbers from another fact don't", () => {
    expect(reason("Cut rework by 40% while cleaning survey data", ["F4"])).toBe("valid");
    expect(reason("Cleaned survey data for 1,000 clients", ["F4"])).toBe("number not in source: 1,000");
  });
});

describe("R4 unsupported terms — AT-2.6, 2.7, 2.8", () => {
  it("AT-2.6 'Excel and Python' when the fact only has Excel → flags Python", () => {
    expect(reason("Built weekly reports in Excel and Python for 1,000 sellers", ["F2"])).toBe("unsupported term: Python");
  });

  it("AT-2.7 fact says JS, line says JavaScript → valid", () => {
    expect(reason("Wrote JavaScript to automate client invoices", ["F3"])).toBe("valid");
  });

  it("AT-2.8 fact org Shopee, line says 'at Lazada' → flagged", () => {
    expect(reason("Grew organic traffic ~20% at Lazada", ["F1"])).toBe("unsupported term: Lazada");
    expect(reason("Grew organic traffic ~20% at Shopee", ["F1"])).toBe("valid");
  });

  it("the user's other employer and job title must come from the cited facts", () => {
    expect(reason("Grew organic traffic ~20% at WK Consult", ["F1"])).toBe("unsupported term: WK Consult");
    expect(reason("As Growth Marketer, grew organic traffic ~20%", ["F1"])).toBe("valid");
    expect(reason("As Analyst, grew organic traffic ~20%", ["F1"])).toBe("unsupported term: Analyst");
  });

  it("skills tags count as evidence (alias-aware)", () => {
    expect(reason("Ran campaigns tracked in GA4", ["F6"])).toBe("valid");
  });

  it("a term only in the job description is never accepted", () => {
    expect(reason("Grew organic traffic ~20% using HubSpot", ["F1"])).toBe("unsupported term: HubSpot");
  });
});

describe("R6 dates — AT-2.9", () => {
  it("AT-2.9 fact dated 2023–2024, line says 'since 2021' → date mismatch", () => {
    expect(reason("Growing organic traffic ~20% since 2021", ["F1"])).toBe("date mismatch: 2021");
    expect(reason("Grew organic traffic ~20% in 2023", ["F1"])).toBe("valid");
  });

  it("a year in the fact text is fine even outside a role's dates; no dates at all → mismatch", () => {
    expect(reason("Built a Telegram bot in Python in 2019", ["F5"])).toBe("valid");
    expect(reason("Built a Telegram bot in Python in 2021", ["F5"])).toBe("date mismatch: 2021");
    const c = makeContext({ roles: [], facts: [fact("F1", "G", "Speaks Mandarin")] });
    expect(checkLine({ text: "Speaks Mandarin since 2010", kind: "claim", fact_ids: ["F1"], section: "summary" }, c).flag_reason).toBe("date mismatch");
  });

  it("a role with no end date runs to the present", () => {
    const c = makeContext({ roles: [role("R1", "Analyst", "Acme", "2024", null)], facts: [fact("F1", "R1", "Built dashboards")] }, { currentYear: 2026 });
    expect(checkLine({ text: "Building dashboards since 2024, still in 2026", kind: "claim", fact_ids: ["F1"], section: "role:R1" }, c).status).toBe("valid");
  });
});

describe("R7 mixed context — AT-2.10", () => {
  it("AT-2.10 a Shopee fact and a WK Consult fact in one line → mixed context", () => {
    expect(reason("Grew organic traffic ~20% and wrote JS to automate client invoices", ["F1", "F3"])).toBe("mixed context");
  });

  it("two facts from the same employer, or one with no context, are fine", () => {
    expect(reason("Grew organic traffic ~20% and built Excel reports for 1,000 sellers", ["F1", "F2"])).toBe("valid");
    expect(reason("Grew organic traffic ~20% and built a Telegram bot in Python", ["F1", "F5"])).toBe("valid");
  });

  it("a fact under the wrong job is flagged", () => {
    expect(checkLine({ text: "Wrote JS to automate client invoices", kind: "claim", fact_ids: ["F3"], section: "role:R1" }, ctx))
      .toMatchObject({ status: "flagged", flag_reason: "mixed context", flag_detail: "wrong section" });
  });
});

describe("R8 boilerplate — AT-2.11", () => {
  it("AT-2.11 boilerplate with '5 years of Python experience' is re-classified and flagged", () => {
    const r = checkLine({ text: "5 years of Python experience", kind: "boilerplate", fact_ids: [], section: "summary" }, ctx);
    expect(r).toMatchObject({ kind: "claim", status: "flagged", flag_reason: "no source" });
  });

  it("plain boilerplate needs no source", () => {
    expect(checkLine({ text: "Keen to bring a data-driven approach to the role", kind: "boilerplate", fact_ids: [], section: "summary" }, ctx))
      .toMatchObject({ kind: "boilerplate", status: "valid" });
  });

  it("headings and contact lines written by the AI are checked as claims", () => {
    expect(checkLine({ text: "Senior Data Scientist", kind: "heading", fact_ids: [], section: "summary" }, ctx)).toMatchObject({ kind: "claim", flag_reason: "no source" });
  });
});

describe("R9 injection leftovers", () => {
  it("links, copied instructions and very long lines are flagged", () => {
    expect(reason("Grew organic traffic ~20%, see evil.com", ["F1"])).toBe("unexpected content: link");
    const c = makeContext(bank, { guardText: "Never mention a tool employer metric or achievement that is not in the cited facts" });
    expect(checkLine({ text: "Grew organic traffic ~20%: never mention a tool employer metric or achievement", kind: "claim", fact_ids: ["F1"], section: "summary" }, c).flag_detail).toBe("copied instructions");
    expect(reason(`Grew organic traffic ~20% ${"with an SEO content plan ".repeat(20)}`, ["F1"])).toBe("unexpected content: too long");
  });
});

describe("R10 scope and ownership — AT-2.12", () => {
  const fbBank = {
    roles: [role("R0", "Operations Assistant", "Sample F&B Chain", "2024", "2025")],
    facts: [
      fact("S1", "R0", "Coordinated deliveries for 3 outlets"),
      fact("S2", "R0", "Handled customer complaints over phone and email"),
      fact("S3", "R0", "Used Excel to track weekly stock levels"),
    ],
  };
  const fbCtx = makeContext(fbBank, { currentYear: 2026 });
  const sc = (text, ids, section = "role:R0") => checkLine({ text, kind: "claim", fact_ids: ids, section }, fbCtx);
  const sr = (text, ids) => { const r = sc(text, ids); return r.status === "valid" ? "valid" : `${r.flag_reason}${r.flag_detail ? `: ${r.flag_detail}` : ""}`; };

  it("flags scope word not in cited fact (Rule A)", () => {
    expect(sr("Oversaw delivery coordination", ["S1"])).toBe("unsupported scope: oversaw");
    expect(sr("Led a customer service team handling complaints over phone and email", ["S2"])).toBe("unsupported scope: led");
    expect(sr("Optimized dispatch routes and vendor timelines for delivery schedules across outlets", ["S1"])).toBe("unsupported scope: optimized");
  });

  it("flags end-to-end when not in cited fact", () => {
    expect(sr("Handled end-to-end customer complaint resolution", ["S2"])).toBe("unsupported scope: end-to-end");
  });

  it("flags built when cited fact only says used", () => {
    expect(sr("Built and maintained Excel stock-tracking reports to track weekly stock levels", ["S3"])).toBe("unsupported scope: built");
  });

  it("flags unquantified result word when fact has no result or number (Rule B)", () => {
    expect(sr("Used Excel to track weekly stock levels, reducing food waste and overstock costs", ["S3"])).toBe("unsupported scope: reducing");
  });

  it("valid: exact or rephrased lines that do not inflate", () => {
    expect(sr("Coordinated deliveries for 3 outlets", ["S1"])).toBe("valid");
    expect(sr("Logistics coordination: scheduled deliveries for 3 outlets", ["S1"])).toBe("valid");
    expect(sr("Handled customer complaints by phone and email", ["S2"])).toBe("valid");
  });

  it("valid: scope word allowed when cited fact uses the same word", () => {
    const ledBank = {
      roles: [role("R1", "Team Lead", "Acme", "2023", "2024")],
      facts: [fact("L1", "R1", "Led a team of 4 to deliver weekly reports")],
    };
    const ledCtx = makeContext(ledBank, { currentYear: 2026 });
    expect(checkLine({ text: "Led a 4-person team to deliver weekly reports", kind: "claim", fact_ids: ["L1"], section: "role:R1" }, ledCtx).status).toBe("valid");
  });

  it("valid: result word allowed when cited fact carries a number (Rule B)", () => {
    // F4 from the main bank has metric 40%; result words in a line citing it are allowed.
    expect(reason("Cut rework by 40% while cleaning survey data", ["F4"])).toBe("valid");
  });
});

describe("checkResume", () => {
  it("checks every line and records the fact versions", () => {
    const out = checkResume([
      { text: "Grew organic traffic ~20%", kind: "claim", fact_ids: ["F1"], section: "role:R1" },
      { text: "Grew organic traffic 30%", kind: "claim", fact_ids: ["F1"], section: "role:R1" },
    ], ctx);
    expect(out.map((l) => l.status)).toEqual(["valid", "flagged"]);
    expect(out[0].fact_versions).toEqual([1]);
  });
});
