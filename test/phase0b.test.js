// Phase 0b: profile header fields, feedback (AT-0.9), upload safety (AT-0.8).

import { describe, it, expect, beforeEach } from "vitest";
import { Document, Packer, Paragraph } from "docx";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { seedBank } from "./helpers.js";
import { clearConfigCache } from "../src/config.js";
import { cleanPageUrl } from "../src/feedback.js";
import { readResumeFile, readTextUpload, sniffBytes, FileReadError } from "../public/files.js";

const ORIGIN = "http://localhost:8787";
let env, aiReplies;

beforeEach(() => {
  clearConfigCache();
  aiReplies = [];
  env = {
    DB: createD1(), DEV_LOGIN: "1",
    ASSETS: { fetch: async () => new Response("ok") },
    AI: { run: async () => ({ response: JSON.stringify(aiReplies.shift()) }) },
  };
});

async function call(cookie, method, path, body, { ip = "1.1.1.1", ua } = {}) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: {
      ...(method !== "GET" ? { origin: ORIGIN } : {}), ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-connecting-ip": ip, ...(ua ? { "user-agent": ua } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null };
}
const login = async (email) => {
  const res = await worker.fetch(new Request(ORIGIN + "/api/auth/dev", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }),
  }), env);
  return res.headers.get("set-cookie").split(";")[0];
};
const rows = (sql, ...a) => env.DB.raw.prepare(sql).all(...a);

// ---------------------------------------------------------------- profile
describe("profile header fields", () => {
  it("saves structured fields and builds the header in order: location · phone · email · LinkedIn · portfolio", async () => {
    const c = await login("a@x.com");
    const r = await call(c, "PUT", "/api/profile", {
      name: "Alex Tan", email: "alex@example.com", phone: "+65 9123 4567", location: "Singapore",
      linkedin_url: "linkedin.com/in/alextan", portfolio_url: "https://alex.dev/",
    });
    expect(r.status).toBe(200);
    const p = (await call(c, "GET", "/api/bank")).body.profile;
    expect(p).toMatchObject({ name: "Alex Tan", email: "alex@example.com", linkedin_url: "https://linkedin.com/in/alextan", portfolio_url: "https://alex.dev/" });
    expect(p.header).toBe("Singapore · +65 9123 4567 · alex@example.com · linkedin.com/in/alextan · alex.dev");
  });

  it("the tailored resume header uses the structured fields, never the AI", async () => {
    const c = await login("a@x.com");
    await seedBank(env.DB, "a@x.com", { profile: { name: "Alex", contact: "old line" }, facts: [{ kind: "G", text: "Did 3 things" }] });
    await call(c, "PUT", "/api/profile", { name: "Alex Tan", location: "Singapore", phone: "8123 4567" });
    aiReplies.push({ title: "", company: "", seniority: "unknown", must_have_skills: [], nice_to_have_skills: [], responsibilities: [], keywords: [] }, { summary: [{ text: "Did 3 things", kind: "claim", facts: ["F1"] }], roles: [], contact: "AI-made contact" });
    const r = await call(c, "POST", "/api/resumes", { jobDescription: "a job" });
    expect(r.body.header).toEqual({ name: "Alex Tan", contact: "Singapore · 8123 4567" });
  });

  it("existing accounts keep their old contact line until they fill in a field", async () => {
    const c = await login("a@x.com");
    await seedBank(env.DB, "a@x.com", { profile: { name: "Alex", contact: "alex@x.com | Singapore" } });
    expect((await call(c, "GET", "/api/bank")).body.profile.header).toBe("alex@x.com | Singapore");
    await call(c, "PUT", "/api/profile", { name: "Alex" }); // contact not sent → kept
    const p = (await call(c, "GET", "/api/bank")).body.profile;
    expect(p.contact).toBe("alex@x.com | Singapore");
    expect(p.header).toBe("alex@x.com | Singapore");
  });

  it("validates each field with a clear error", async () => {
    const c = await login("a@x.com");
    const bad = async (body, field) => {
      const r = await call(c, "PUT", "/api/profile", { name: "A", ...body });
      expect(r.status).toBe(400);
      expect(r.body.error.field).toBe(field);
    };
    await bad({ email: "not-an-email" }, "email");
    await bad({ phone: "1".repeat(41) }, "phone");
    await bad({ linkedin_url: "javascript:alert(1)" }, "linkedin_url");
    await bad({ portfolio_url: "not a url" }, "portfolio_url");
    expect((await call(c, "PUT", "/api/profile", { email: "a@b.co" })).body.error.field).toBe("name");
  });

  it("download my data includes the profile fields", async () => {
    const c = await login("a@x.com");
    await call(c, "PUT", "/api/profile", { name: "Alex", phone: "8123 4567" });
    expect((await call(c, "GET", "/api/account/export")).body.profile).toMatchObject({ name: "Alex", phone: "8123 4567" });
  });
});

// ---------------------------------------------------------------- AT-0.9 feedback
describe("AT-0.9 feedback", () => {
  it("signed-in feedback is saved with type, message, page_url, user_agent and user_id", async () => {
    const c = await login("a@x.com");
    const r = await call(c, "POST", "/api/feedback", { type: "bug", message: "The PDF upload froze", page_url: `${ORIGIN}/#/onboarding` }, { ua: "TestBrowser/1.0" });
    expect(r).toEqual({ status: 200, body: { ok: true } });
    const [f] = rows("SELECT f.type, f.message, f.page_url, f.user_agent, f.status, u.email FROM feedback f JOIN users u ON u.id = f.user_id");
    expect(f).toEqual({ type: "bug", message: "The PDF upload froze", page_url: "/#/onboarding", user_agent: "TestBrowser/1.0", status: "new", email: "a@x.com" });
    expect(rows("SELECT name FROM events WHERE name = 'feedback_submitted'")).toHaveLength(1);
  });

  it("works signed out (user_id empty)", async () => {
    expect((await call(null, "POST", "/api/feedback", { type: "other", message: "Love it", page_url: "/" })).status).toBe(200);
    expect(rows("SELECT user_id FROM feedback")).toEqual([{ user_id: null }]);
  });

  it("signed-out: 3 per hour per IP, the 4th gets 429", async () => {
    for (let i = 0; i < 3; i++) expect((await call(null, "POST", "/api/feedback", { type: "other", message: `m${i}` }, { ip: "5.5.5.5" })).status).toBe(200);
    expect((await call(null, "POST", "/api/feedback", { type: "other", message: "m4" }, { ip: "5.5.5.5" })).status).toBe(429);
    expect((await call(null, "POST", "/api/feedback", { type: "other", message: "other ip" }, { ip: "6.6.6.6" })).status).toBe(200);
  });

  it("a filled honeypot is silently discarded", async () => {
    const r = await call(null, "POST", "/api/feedback", { type: "bug", message: "spam", website: "http://spam.example" });
    expect(r.status).toBe(200);
    expect(rows("SELECT * FROM feedback")).toEqual([]);
  });

  it("rejects missing type, empty or over-long messages", async () => {
    expect((await call(null, "POST", "/api/feedback", { type: "rant", message: "x" })).body.error.field).toBe("type");
    expect((await call(null, "POST", "/api/feedback", { type: "bug", message: "   " })).body.error.field).toBe("message");
    expect((await call(null, "POST", "/api/feedback", { type: "bug", message: "x".repeat(2001) })).body.error.field).toBe("message");
  });

  it("page URLs never keep query strings (e.g. sign-in tokens) or other sites", () => {
    expect(cleanPageUrl("/#/email-login?token=abc123", ORIGIN)).toBe("/#/email-login");
    expect(cleanPageUrl(`${ORIGIN}/privacy?utm=x`, ORIGIN)).toBe("/privacy");
    expect(cleanPageUrl("https://evil.example/#/bank", ORIGIN)).toBeNull();
  });

  it("admins see it; the author gets it in their export; deleting the account deletes it, and only theirs", async () => {
    env.ADMIN_EMAILS = "boss@x.com";
    const c = await login("a@x.com");
    await call(c, "POST", "/api/feedback", { type: "feature_request", message: "Cover letters please" });
    expect((await call(c, "GET", "/api/account/export")).body.feedback).toMatchObject([{ type: "feature_request", message: "Cover letters please" }]);
    const admin = await login("boss@x.com");
    expect((await call(admin, "GET", "/api/admin/feedback")).body.feedback).toMatchObject([{ message: "Cover letters please", signed_in: 1 }]);
    // Other people's feedback, and feedback sent while signed out, stays.
    await call(admin, "POST", "/api/feedback", { type: "bug", message: "From someone else" });
    await call(null, "POST", "/api/feedback", { type: "bug", message: "Signed out" });
    await call(c, "POST", "/api/account/delete", { confirm: "DELETE" });
    expect(rows("SELECT message FROM feedback ORDER BY id")).toEqual([{ message: "From someone else" }, { message: "Signed out" }]);
  });

  it("deleting the account also deletes the copy of a resume line they reported", async () => {
    const c = await login("a@x.com");
    const { id } = rows("SELECT id FROM users WHERE email = 'a@x.com'")[0];
    env.DB.raw.prepare("INSERT INTO feedback (user_id, type, message, created_at, resume_line_id, fact_ids) VALUES (?, 'wrong_content', 'Line: \"Led 9 people\"', '2026-12-12T00:00:00Z', 'L1', '[\"F1\"]')").run(id);
    await call(c, "POST", "/api/account/delete", { confirm: "DELETE" });
    expect(rows("SELECT * FROM feedback")).toEqual([]);
  });

  it("the data download says what it leaves out", async () => {
    const c = await login("a@x.com");
    const { note } = (await call(c, "GET", "/api/account/export")).body;
    expect(note).toMatch(/Not included: the activity log/);
    expect(note).not.toMatch(/everything/i);
  });
});

// ---------------------------------------------------------------- AT-0.8 uploads
const fileOf = (bytes, name) => {
  const u8 = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  return { name, type: "", size: u8.byteLength, arrayBuffer: async () => u8.slice().buffer };
};
const fakePdfjs = { getDocument: () => ({ promise: Promise.resolve({
  numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: [{ str: "Alex Tan — Senior Analyst at Acme, cut reporting time from 3 days to 5 hours", hasEOL: true }] }) }),
  destroy: async () => {},
}) }) };
const pdfBytes = (size) => { const b = new Uint8Array(size); b.set(new TextEncoder().encode("%PDF-1.7\n")); return b; };

describe("AT-0.8 upload safety", () => {
  it("rejects a PDF over 5 MB", async () => {
    await expect(readResumeFile(fileOf(pdfBytes(6 * 1024 * 1024), "big.pdf"), { pdfjs: fakePdfjs })).rejects.toThrow(/over 5 MB/);
  });

  it("rejects an .exe renamed to .pdf", async () => {
    const exe = new Uint8Array(2048); exe.set([0x4d, 0x5a, 0x90, 0x00]);
    await expect(readResumeFile(fileOf(exe, "resume.pdf"))).rejects.toThrow(/isn't a real PDF/);
  });

  it("rejects a .png (even renamed)", async () => {
    const png = new Uint8Array(512); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(readResumeFile(fileOf(png, "resume.png"))).rejects.toThrow(/That's an image/);
    await expect(readResumeFile(fileOf(png, "resume.pdf"))).rejects.toThrow(/That's an image/);
  });

  it("accepts a valid 1 MB PDF", async () => {
    const r = await readResumeFile(fileOf(pdfBytes(1024 * 1024), "resume.pdf"), { pdfjs: fakePdfjs });
    expect(r.kind).toBe("pdf");
    expect(r.text).toContain("Senior Analyst");
  });

  it("the content decides, not the name: a real Word file named .pdf is read as Word", async () => {
    const buf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("Built dashboards used by 30 managers")] }] }));
    const r = await readResumeFile(fileOf(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), "resume.pdf"));
    expect(r).toMatchObject({ kind: "docx", text: "Built dashboards used by 30 managers" });
  });

  it("rejects a zip that isn't a Word document, and old .doc files", async () => {
    const zip = new Uint8Array(100); zip.set([0x50, 0x4b, 0x03, 0x04]);
    await expect(readResumeFile(fileOf(zip, "resume.docx"))).rejects.toThrow(/valid Word/);
    const ole = new Uint8Array(512); ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expect(readResumeFile(fileOf(ole, "resume.doc"))).rejects.toThrow(/Save As/);
  });

  it("text uploads: ≤ 1 MB and must really be text", async () => {
    expect(await readTextUpload(fileOf("type,ref,text,dates\nname,,Alex,\n", "facts.csv"))).toContain("Alex");
    await expect(readTextUpload(fileOf("a".repeat(1024 * 1024 + 1), "big.txt"))).rejects.toThrow(/over 1 MB/);
    const disguised = new Uint8Array([0x4d, 0x5a, 0x00, 0x00, 0x41]);
    await expect(readTextUpload(fileOf(disguised, "notes.txt"))).rejects.toBeInstanceOf(FileReadError);
  });

  it("sniffBytes recognises each type", () => {
    const b = (...x) => new Uint8Array([...x, ...new Array(16).fill(0x41)]);
    expect(sniffBytes(new TextEncoder().encode("junk\n%PDF-1.4"))).toBe("pdf");
    expect(sniffBytes(b(0x50, 0x4b, 0x03, 0x04))).toBe("zip");
    expect(sniffBytes(b(0xff, 0xd8, 0xff))).toBe("image");
    expect(sniffBytes(b(0x4d, 0x5a))).toBe("exe");
    expect(sniffBytes(new TextEncoder().encode("plain text"))).toBe("text");
  });
});
