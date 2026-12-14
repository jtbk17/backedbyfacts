// One-off: build the free resume templates (public/downloads/) with the app's
// own export code (public/export.js), so each template matches real downloads
// exactly. Re-run after changing the text:  node scripts/make-template.mjs
// To rebuild only some files, name them:  node scripts/make-template.mjs cover-letter-template

import { writeFileSync, mkdirSync } from "node:fs";
import * as PDFLib from "pdf-lib";
import * as docx from "docx";

globalThis.window = { PDFLib, docx }; // export.js expects the browser globals
const { buildPdf, buildDocx, buildCoverLetterPdf, buildCoverLetterDocx } = await import("../public/export.js");

const line = (section, text) => ({ section, kind: "claim", text, status: "valid", fact_ids: [] });
const header = { name: "Your Full Name", contact: "Singapore · +65 9XXX XXXX · your.name@example.com · linkedin.com/in/yourname" };
const skills = [
  { group: "Tools", items: ["Tool 1", "Tool 2", "Tool 3"] },
  { group: "Languages", items: ["English", "Second language"] },
];

export const TEMPLATES = [
  {
    slug: "ats-resume-template", layout: "classic",
    v: {
      header, posting: { title: "ATS resume template" },
      roles: [
        { id: "R1", job_title: "Your Job Title", org: "Company Name", dates: "Mon YYYY – Present" },
        { id: "R2", job_title: "Previous Job Title", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
      ],
      education: [{ text: "Degree or Diploma, University or Polytechnic", dates: "YYYY" }],
      resume: { skills },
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
    },
  },
  {
    slug: "one-page-resume-template", layout: "compact",
    v: {
      header, posting: { title: "One-page resume template" },
      roles: [
        { id: "R1", job_title: "Your Job Title", org: "Company Name", dates: "Mon YYYY – Present" },
        { id: "R2", job_title: "Previous Job Title", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
        { id: "R3", job_title: "Earlier Job Title", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
      ],
      education: [{ text: "Degree or Diploma, University or Polytechnic", dates: "YYYY" }],
      resume: { skills },
      lines: [
        line("summary", "One or two lines: your role, years of experience and one strong result."),
        line("role:R1", "Your most relevant achievement for this job, with a real number if you have one."),
        line("role:R1", "A second achievement: what you did and what changed because of it."),
        line("role:R1", "A third, shorter bullet. This layout fits three jobs on one page."),
        line("role:R2", "Two or three bullets for the previous job."),
        line("role:R2", "Keep each bullet to one line where you can."),
        line("role:R3", "One line for older roles, or leave them out."),
        line("certifications", "Certification name, issuing body, year"),
      ],
    },
  },
  {
    slug: "fresh-graduate-resume-template", layout: "classic",
    v: {
      header, posting: { title: "Fresh graduate resume template" },
      order: ["summary", "education", "experience", "projects", "skills", "certifications"],
      roles: [
        { id: "R1", job_title: "Intern, Department", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
        { id: "R2", job_title: "Part-time role or National Service vocation", org: "Organisation", dates: "Mon YYYY – Mon YYYY" },
      ],
      education: [
        { text: "Degree or Diploma (major), University or Polytechnic. GPA or honours, written as your institution awards it", dates: "YYYY" },
      ],
      resume: { skills },
      lines: [
        line("summary", "Two lines: your degree or diploma, and your strongest internship or project result. Example: Business Analytics graduate with a data internship; built Tableau dashboards used by 14 outlet managers."),
        line("role:R1", "What you built, analysed or improved during the internship, with the tools you used and a real result."),
        line("role:R1", "A second internship achievement. Numbers help: how many people, records, hours or outlets."),
        line("role:R2", "One or two bullets: what you were trusted with (training others, handling stock, leading a section)."),
        line("projects", "Final-year or capstone project: what you did yourself, the tools, and the outcome."),
        line("projects", "CCA or competition: your role, what you organised or achieved, and its scale."),
        line("certifications", "Online course or certification, provider, year"),
      ],
    },
  },
  {
    slug: "career-change-resume-template", layout: "classic",
    v: {
      header, posting: { title: "Career change resume template" },
      order: ["summary", "projects", "experience", "certifications", "education", "skills"],
      roles: [
        { id: "R1", job_title: "Your Current or Last Job Title", org: "Company Name", dates: "Mon YYYY – Present" },
        { id: "R2", job_title: "Previous Job Title", org: "Company Name", dates: "Mon YYYY – Mon YYYY" },
      ],
      education: [{ text: "Degree or Diploma, University or Polytechnic", dates: "YYYY" }],
      resume: { skills },
      lines: [
        line("summary", "Two lines: the field you're moving into, the training or projects that prepare you for it, and the strengths you bring from your current career."),
        line("projects", "Your strongest project in the new field: what you did, the tools you used, and the result."),
        line("projects", "A second project or practical assignment from a course or bootcamp."),
        line("role:R1", "Pick achievements from your current job that use skills the new field needs (analysis, leading people, working with clients)."),
        line("role:R1", "Use the new field's words where they are true for you."),
        line("role:R2", "One or two bullets for earlier roles."),
        line("certifications", "Course, bootcamp or certification for the new field, provider, year"),
      ],
    },
  },
];

// The free cover letter template, built with the app's own cover letter export.
// The date line is a placeholder, so the template never shows a stale date.
const para = (n, text) => ({ section: `para:${n}`, kind: "claim", text, status: "valid", fact_ids: [] });
export const LETTERS = [
  {
    slug: "cover-letter-template",
    v: {
      header, posting: { title: "Cover letter template" },
      letter: { greeting: "Dear Ms or Mr Surname (or Dear Hiring Manager),", tone: "formal" },
      lines: [
        para(1, "Opening: name the job and the company, then give your strongest, most relevant result in one sentence. Example: I'd like to apply for the Operations Executive role at Company Name. In four years at my current company, I cut late deliveries by 18% by re-planning routes with our drivers."),
        para(2, "Evidence: two or three specific things you've done that match the job ad's main requirements. Say what you did and what changed because of it, and use real numbers only. Don't repeat your resume line by line; add the context a bullet point can't."),
        para(3, "Why this company: one or two sentences about something specific to them, such as a product, a project or the customers they serve. If you could swap in another company's name and it still made sense, make it more specific."),
        para(4, "Close: thank them for their time and say you'd welcome the chance to discuss the role. Keep the whole letter to one page, around 150 to 300 words."),
      ],
    },
  },
];
const placeholderDate = { toLocaleDateString: () => "Date, e.g. 14 December 2026" };

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1].endsWith("make-template.mjs")) {
  mkdirSync("public/downloads", { recursive: true });
  const only = process.argv.slice(2);
  const wanted = (t) => !only.length || only.includes(t.slug);
  for (const t of LETTERS.filter(wanted)) {
    const pdf = await buildCoverLetterPdf(t.v, placeholderDate);
    writeFileSync(`public/downloads/${t.slug}.pdf`, Buffer.from(await pdf.blob.arrayBuffer()));
    const word = await buildCoverLetterDocx(t.v, placeholderDate);
    writeFileSync(`public/downloads/${t.slug}.docx`, Buffer.from(await word.blob.arrayBuffer()));
    console.log(`wrote public/downloads/${t.slug}.pdf and .docx`);
  }
  for (const t of TEMPLATES.filter(wanted)) {
    const pdf = await buildPdf(t.v, t.layout);
    writeFileSync(`public/downloads/${t.slug}.pdf`, Buffer.from(await pdf.blob.arrayBuffer()));
    const word = await buildDocx(t.v, t.layout);
    writeFileSync(`public/downloads/${t.slug}.docx`, Buffer.from(await word.blob.arrayBuffer()));
    console.log(`wrote public/downloads/${t.slug}.pdf and .docx`);
  }
}
