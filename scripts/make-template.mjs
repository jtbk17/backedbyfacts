// One-off: build the free ATS resume template (public/downloads/) with the
// app's own export code (public/export.js), so the template matches real
// downloads exactly. Re-run after changing the text:  node scripts/make-template.mjs

import { writeFileSync, mkdirSync } from "node:fs";
import * as PDFLib from "pdf-lib";
import * as docx from "docx";

globalThis.window = { PDFLib, docx }; // export.js expects the browser globals
const { buildPdf, buildDocx } = await import("../public/export.js");

const line = (section, text) => ({ section, kind: "claim", text, status: "valid", fact_ids: [] });
const template = {
  header: { name: "Your Full Name", contact: "Singapore · +65 9XXX XXXX · your.name@example.com · linkedin.com/in/yourname" },
  posting: { title: "ATS resume template" },
  roles: [
    { id: "R1", job_title: "Your Job Title", org: "Company Name", dates: "Mon YYYY – Present" },
    { id: "R2", job_title: "Previous Job Title", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
  ],
  education: [{ text: "Degree or Diploma, University or Polytechnic", dates: "YYYY" }],
  resume: { skills: [
    { group: "Tools", items: ["Tool 1", "Tool 2", "Tool 3"] },
    { group: "Languages", items: ["English", "Second language"] },
  ] },
  lines: [
    line("summary", "Two lines about who you are professionally and your strongest, most relevant result. Example: Operations executive with four years in logistics; cut late deliveries by 18% by redesigning driver routes."),
    line("role:R1", "Start with a strong verb, say what you did, and end with a real result: Built six dashboards used by 14 outlet managers."),
    line("role:R1", "Use real numbers where you have them (people, money, time, volume). Never round up."),
    line("role:R1", "Put the bullets that match the job you're applying for first."),
    line("role:R1", "Three to six bullets per job is plenty."),
    line("role:R2", "Fewer bullets for older or less relevant roles."),
    line("role:R2", "Use the job ad's words where they are true for you, e.g. \"stakeholder management\"."),
    line("projects", "Project name: what you built or did, the tools you used, and the outcome."),
    line("certifications", "Certification name, issuing body, year"),
  ],
};

mkdirSync("public/downloads", { recursive: true });
const pdf = await buildPdf(template, "classic");
writeFileSync("public/downloads/ats-resume-template.pdf", Buffer.from(await pdf.blob.arrayBuffer()));
const word = await buildDocx(template, "classic");
writeFileSync("public/downloads/ats-resume-template.docx", Buffer.from(await word.blob.arrayBuffer()));
console.log("wrote public/downloads/ats-resume-template.pdf and .docx");
