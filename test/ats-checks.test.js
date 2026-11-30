// Free ATS resume checker: AT-C.1 to AT-C.3 (pure checks, run in Node here).
import { describe, it, expect } from "vitest";
import { readabilityChecks, detectColumns, jobMatch, findHeadings, dateRanges } from "../public/shared/ats-checks.js";

const GOOD = `Daniel Tan
Singapore · +65 9123 4567 · daniel.tan@example.com

Summary
Software engineer building React and Node.js features for a payments dashboard used by 300 small businesses.

Experience
Software Engineer, Tembusu Tech Pte Ltd    Jul 2023 – Present
• Built React pages for a merchant dashboard used by 300 small businesses across Singapore and Malaysia
• Cut page load time from 4 seconds to 1.5 seconds by lazy-loading charts and caching API responses
• Wrote Node.js APIs for invoice exports, with unit tests for each endpoint and documentation for the support team
• Review pull requests for 3 teammates each week and run a fortnightly session on testing practices
Software Engineering Intern, Orchid Pay    May 2022 – Aug 2022
• Paired with a senior engineer to move two reports from a nightly batch job to a live dashboard used by the operations team
• Fixed 25 bugs in a Java payments service and raised unit test coverage from 55% to 80% over the summer
• Built a small internal tool in Python that checked daily settlement files and emailed the finance team

Education
BSc (Information Systems), Singapore Management University, 2023
Final-year project: a TypeScript app for booking campus study rooms, used by about 400 students in its first term

Skills
JavaScript, TypeScript, React, Node.js, Java, Python, Git, PostgreSQL`;

const status = (r, id) => r.checks.find((c) => c.id === id)?.status;

describe("AT-C.1 readability checks", () => {
  it("a good resume passes every check; the summary counts passes, no score", () => {
    const r = readabilityChecks(GOOD, { kind: "docx" });
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([
      ["text", "pass"], ["contact", "pass"], ["headings", "pass"], ["dates", "pass"], ["length", "pass"], ["personal", "pass"],
    ]);
    expect(r).toMatchObject({ passed: 6, total: 6 });
    expect(JSON.stringify(r)).not.toMatch(/score/i);
  });

  it("PDFs get the layout check; two columns fail it", () => {
    expect(status(readabilityChecks(GOOD, { kind: "pdf", twoColumn: false }), "columns")).toBe("pass");
    const r = readabilityChecks(GOOD, { kind: "pdf", twoColumn: true });
    expect(status(r, "columns")).toBe("fail");
    expect(r).toMatchObject({ passed: 6, total: 7 });
  });

  it("missing headings, contact details and dates fail with the right reason", () => {
    const t = GOOD.replace("Education\n", "My learning\n").replace("Skills\n", "Toolbox\n")
      .replace("+65 9123 4567 · daniel.tan@example.com", "").replace(/Jul 2023 – Present|May 2022 – Aug 2022/g, "");
    const r = readabilityChecks(t, {});
    const h = r.checks.find((c) => c.id === "headings");
    expect(h.status).toBe("fail");
    expect(h.detail).toBe("We found Experience. We didn't find Education or Skills.");
    expect(status(r, "contact")).toBe("fail");
    expect(status(r, "dates")).toBe("fail");
  });

  it("only one of email / phone is a warning, and says which is missing", () => {
    const r = readabilityChecks(GOOD.replace("daniel.tan@example.com", ""), {});
    const c = r.checks.find((x) => x.id === "contact");
    expect(c).toMatchObject({ status: "warn", detail: "We didn't find an email address." });
  });

  it("NRIC numbers and dates of birth are flagged but never repeated back", () => {
    const r = readabilityChecks(`${GOOD}\nNRIC: S1234567D\nDate of birth: 1 Jan 1998`, {});
    const p = r.checks.find((c) => c.id === "personal");
    expect(p.status).toBe("fail");
    expect(p.title).toBe("Remove your NRIC number and date of birth");
    expect(JSON.stringify(r)).not.toMatch(/S1234567D|1998/);
  });

  it("very little text fails (scanned image); short and long resumes get a length warning", () => {
    expect(status(readabilityChecks("Daniel Tan resume", {}), "text")).toBe("fail");
    const short = readabilityChecks(GOOD.split("Education")[0].slice(0, 700), {});
    expect(status(short, "length")).toBe("warn");
    const long = readabilityChecks(GOOD + "\n" + "Delivered measurable results for the team. ".repeat(160), {});
    expect(long.checks.find((c) => c.id === "length")).toMatchObject({ status: "warn", title: "Quite long" });
  });

  it("recognises common heading variants and run-in headings", () => {
    expect([...findHeadings("Work History\nAcademic Qualifications\nTechnical Skills:")]).toEqual(["experience", "education", "skills"]);
    expect([...findHeadings("**Skills.** Excel, SQL\nEducation. BSc, NUS")].sort()).toEqual(["education"]);
    expect([...findHeadings("Skills. Excel, SQL\nEducation. BSc, NUS")].sort()).toEqual(["education", "skills"]);
  });

  it("reads common date range formats", () => {
    expect(dateRanges("Jan 2023 – Present\n2019 - 2021\n03/2020 to 05/2022\nSeptember 2018 — Now")).toBe(4);
    expect(dateRanges("Graduated 2023")).toBe(0);
  });
});

describe("AT-C.2 two-column detection (text positions; real PDFs are checked in the browser test)", () => {
  const W = 595;
  const at = (x, y, str) => ({ x, y, w: str.length * 5, str });
  const singleColumn = Array.from({ length: 14 }, (_, i) => i % 3 === 0
    ? [at(40, 800 - i * 20, "Software Engineer, Tembusu Tech Pte Ltd"), at(470, 800 - i * 20, "Jul 2023 – Present")] // right-aligned dates
    : [at(50, 800 - i * 20, "Built React pages for a merchant dashboard used by many businesses")]).flat();
  const twoColumn = Array.from({ length: 12 }, (_, i) => [
    at(40, 800 - i * 20, "Python and SQL work"), at(260, 800 - i * 20, "Built monthly sales dashboards for managers"),
  ]).flat();

  it("a single column with right-aligned dates is not flagged", () => {
    expect(detectColumns([{ width: W, items: singleColumn }])).toEqual({ twoColumn: false, pages: 0 });
  });
  it("a sidebar next to the main text is flagged, on the page where it happens", () => {
    expect(detectColumns([{ width: W, items: singleColumn }, { width: W, items: twoColumn }])).toEqual({ twoColumn: true, pages: 1 });
  });
  it("a couple of split lines (e.g. a company on the right) aren't enough", () => {
    const few = [...singleColumn, at(40, 300, "Senior Data Analyst role"), at(300, 300, "Marina Build Pte Ltd Singapore")];
    expect(detectColumns([{ width: W, items: few }]).twoColumn).toBe(false);
  });
  it("very short pages are skipped", () => {
    expect(detectColumns([{ width: W, items: twoColumn.slice(0, 6) }]).twoColumn).toBe(false);
  });
});

describe("AT-C.3 job match", () => {
  it("finds recognised skills in the ad, alias-aware, in ad order and wording", () => {
    const ad = "We need strong MS Excel and SQL skills. Experience with Power BI or Tableau is a plus. Python preferred.";
    const cv = "Built dashboards in Microsoft Excel and Tableau; wrote SQL queries daily.";
    expect(jobMatch(ad, cv)).toEqual({ found: ["MS Excel", "SQL", "Tableau"], missing: ["Power BI", "Python"] });
  });

  it("one skill never implies another; a short name inside a longer one isn't counted twice", () => {
    expect(jobMatch("Must know Python.", "Expert in Excel.")).toEqual({ found: [], missing: ["Python"] });
    const r = jobMatch("Experience with Google Analytics required.", "Used Google Analytics daily.");
    expect(r).toEqual({ found: ["Google Analytics"], missing: [] });
  });

  it("no recognised skills in the ad → both lists empty", () => {
    expect(jobMatch("Friendly team player who loves helping customers.", GOOD)).toEqual({ found: [], missing: [] });
  });
});
