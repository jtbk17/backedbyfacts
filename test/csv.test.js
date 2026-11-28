// CSV import: parser edge cases, template → review payload, other CSVs → text.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseCsv, isTemplateCsv, templateCsvToReview, csvToText } from "../public/lib.js";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, commas and newlines inside quotes, CRLF, BOM", () => {
    const csv = '﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\nlast,,\n';
    expect(parseCsv(csv)).toEqual([
      ["a", "b", "c"],
      ["x, y", 'he said "hi"', "line1\nline2"],
      ["last", "", ""],
    ]);
  });
  it("handles a file without a trailing newline", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("template CSV", () => {
  it("the shipped template imports cleanly", () => {
    const rows = parseCsv(readFileSync(new URL("../public/resume-template.csv", import.meta.url), "utf8"));
    expect(isTemplateCsv(rows)).toBe(true);
    const { review, warnings } = templateCsvToReview(rows);
    expect(warnings).toEqual([]);
    expect(review.profile.name).toBe("Jane Doe");
    expect(review.roles).toEqual([
      { id: "R1", title: "Senior Software Engineer, Acme Payments", dates: "Mar 2021 – Present" },
      { id: "R2", title: "Software Engineer, Beta Logistics", dates: "Jun 2018 – Feb 2021" },
    ]);
    expect(review.facts.map((f) => [f.id, f.kind])).toEqual([["F1", "R1"], ["F2", "R1"], ["F3", "R2"], ["F4", "P"], ["F5", "C"], ["F6", "G"]]);
    expect(review.facts[2].text).toBe("Built a billing service processing 1,200 invoices a day");
    expect(review.education).toEqual([{ text: "BSc Computer Science, National University of Singapore", dates: "2014 – 2018" }]);
    expect(review.skills).toEqual(["Go", "TypeScript", "Redis", "PostgreSQL", "AWS", "Docker"]);
  });

  it("facts can reference roles listed later; header case and column order don't matter", () => {
    const rows = parseCsv("Text,TYPE,Dates,Ref\nShipped v2,fact,,x\nDev,role,2020,x\n");
    const { review } = templateCsvToReview(rows);
    expect(review.facts[0].kind).toBe("R1");
    expect(review.roles[0]).toEqual({ id: "R1", title: "Dev", dates: "2020" });
  });

  it("explains problems instead of failing", () => {
    const rows = parseCsv("type,ref,text,dates\nfact,nope,Did a thing,\nfact,P,Side project,\nhobby,,Chess,\nfact,,,\n");
    const { review, warnings } = templateCsvToReview(rows);
    expect(review.facts.map((f) => f.kind)).toEqual(["G", "P"]);
    expect(warnings).toEqual([
      'Line 2: fact ref "nope" doesn\'t match any role — set to G (background)',
      'Line 4: unknown type "hobby" skipped',
      "Line 5: empty fact skipped",
    ]);
  });
});

describe("other CSVs go to the AI as readable text", () => {
  it("LinkedIn-style export", () => {
    const rows = parseCsv('Company Name,Title,Description,Started On,Finished On\nAcme,Engineer,"Cut latency 40%",Mar 2021,\n');
    expect(isTemplateCsv(rows)).toBe(false);
    expect(csvToText(rows)).toBe("Company Name: Acme\nTitle: Engineer\nDescription: Cut latency 40%\nStarted On: Mar 2021");
  });
});
