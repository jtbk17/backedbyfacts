// Email sign-in links (via Resend) and "one account per email".

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import worker from "../src/index.js";
import { googleCallback } from "../src/auth.js";
import { runCleanup } from "../src/cleanup.js";
import { createD1 } from "./d1-shim.js";

const PROD = "https://backedbyfacts.com";
let env, sent;

beforeEach(() => {
  sent = [];
  env = {
    DB: createD1(),
    RESEND_API_KEY: "re_test",
    MAIL_FROM: "Backed by Facts <noreply@backedbyfacts.com>",
    ASSETS: { fetch: async () => new Response("ok") },
  };
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (String(url) === "https://api.resend.com/emails") {
      sent.push({ headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function call(method, path, body, { cookie, origin = PROD, ip = "1.2.3.4" } = {}) {
  const res = await worker.fetch(new Request(origin + path, {
    method,
    headers: {
      ...(method !== "GET" ? { origin } : {}),
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-connecting-ip": ip,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const txt = await res.text();
  return { status: res.status, body: txt ? JSON.parse(txt) : null, headers: res.headers };
}
const tokenFromEmail = (i = sent.length - 1) => /#\/email-login\?token=([0-9a-f]{64})/.exec(sent[i].body.text)[1];
async function emailSignIn(email, opts) {
  expect((await call("POST", "/api/auth/email", { email }, opts)).status).toBe(200);
  const r = await call("POST", "/api/auth/email/verify", { token: tokenFromEmail() }, opts);
  expect(r.status).toBe(200);
  return r.headers.get("set-cookie").split(";")[0];
}
const users = () => env.DB.raw.prepare("SELECT id, email FROM users ORDER BY created_at").all();

describe("email sign-in link", () => {
  it("emails a single-use link via Resend and signs the person in", async () => {
    expect((await call("GET", "/api/auth/options")).body).toMatchObject({ email: true, dev: false });
    const r = await call("POST", "/api/auth/email", { email: "  Jane@Example.com " });
    expect(r.body).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].headers.authorization).toBe("Bearer re_test");
    expect(sent[0].body.to).toEqual(["jane@example.com"]);
    expect(sent[0].body.from).toBe("Backed by Facts <noreply@backedbyfacts.com>");
    // token lives in the URL fragment (never sent to servers) and isn't stored raw
    const token = tokenFromEmail();
    expect(sent[0].body.text).toContain(`${PROD}/app#/email-login?token=${token}`);
    expect(env.DB.raw.prepare("SELECT * FROM login_links WHERE token_hash = ?").get(token)).toBeUndefined();

    const v = await call("POST", "/api/auth/email/verify", { token });
    expect(v.status).toBe(200);
    const cookie = v.headers.get("set-cookie").split(";")[0];
    expect((await call("GET", "/api/me", undefined, { cookie })).body.email).toBe("jane@example.com");
  });

  it("links work once, expire after 15 minutes, and reject junk", async () => {
    await call("POST", "/api/auth/email", { email: "a@x.com" });
    const token = tokenFromEmail();
    expect((await call("POST", "/api/auth/email/verify", { token })).status).toBe(200);
    const again = await call("POST", "/api/auth/email/verify", { token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("link_invalid");

    await call("POST", "/api/auth/email", { email: "b@x.com" });
    env.DB.raw.prepare("UPDATE login_links SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString());
    expect((await call("POST", "/api/auth/email/verify", { token: tokenFromEmail() })).status).toBe(400);

    for (const token of ["", "abc", "z".repeat(64), "f".repeat(64)]) {
      expect((await call("POST", "/api/auth/email/verify", { token })).status).toBe(400);
    }
  });

  it("rejects invalid email addresses", async () => {
    expect((await call("POST", "/api/auth/email", { email: "not-an-email" })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("limits links per email (5/hour) and per IP (20/hour)", async () => {
    for (let i = 0; i < 5; i++) expect((await call("POST", "/api/auth/email", { email: "a@x.com" })).status).toBe(200);
    const sixth = await call("POST", "/api/auth/email", { email: "a@x.com" });
    expect(sixth.status).toBe(429);
    expect(sent).toHaveLength(5);

    for (let i = 0; i < 15; i++) await call("POST", "/api/auth/email", { email: `p${i}@x.com` }, { ip: "9.9.9.9" });
    for (let i = 0; i < 5; i++) await call("POST", "/api/auth/email", { email: `q${i}@x.com` }, { ip: "9.9.9.9" });
    expect((await call("POST", "/api/auth/email", { email: "r@x.com" }, { ip: "9.9.9.9" })).status).toBe(429);
  });

  it("caps total emails per day to stay inside Resend's free tier", async () => {
    const yesterdayish = new Date(Date.now() - 3600e3).toISOString();
    const ins = env.DB.raw.prepare("INSERT INTO login_links (token_hash, email, ip_hash, created_at, expires_at) VALUES (?, 'x@x.com', ?, ?, ?)");
    for (let i = 0; i < 90; i++) ins.run(`h${i}`, `ip${i}`, yesterdayish, yesterdayish);
    const r = await call("POST", "/api/auth/email", { email: "new@x.com" });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("email_quota");
  });

  it("invite list: same reply for everyone, but nothing is sent to uninvited emails", async () => {
    env.ALLOWED_EMAILS = "me@gmail.com";
    const no = await call("POST", "/api/auth/email", { email: "stranger@gmail.com" });
    const yes = await call("POST", "/api/auth/email", { email: "me@gmail.com" });
    expect(no.body).toEqual(yes.body);
    expect(sent.map((m) => m.body.to[0])).toEqual(["me@gmail.com"]);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM login_links WHERE email = 'stranger@gmail.com'").get().n).toBe(0);
  });

  it("user cap: new emails are told the app is full; existing users still get links", async () => {
    env.MAX_USERS = "1";
    await emailSignIn("first@x.com");
    const r = await call("POST", "/api/auth/email", { email: "second@x.com" });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("app_full");
    expect((await call("POST", "/api/auth/email", { email: "first@x.com" })).status).toBe(200);
  });

  it("is off in production until Resend is configured", async () => {
    delete env.RESEND_API_KEY;
    expect((await call("GET", "/api/auth/options")).body.email).toBe(false);
    expect((await call("POST", "/api/auth/email", { email: "a@x.com" })).status).toBe(503);
  });

  it("local dev without Resend shows the link instead of emailing it", async () => {
    delete env.RESEND_API_KEY;
    env.DEV_LOGIN = "1";
    const r = await call("POST", "/api/auth/email", { email: "a@x.com" }, { origin: "http://localhost:8787" });
    expect(r.body.devLink).toMatch(/^http:\/\/localhost:8787\/app#\/email-login\?token=[0-9a-f]{64}$/);
    expect(sent).toHaveLength(0);
  });

  it("a Resend failure is reported cleanly, without provider details", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bad key re_test", { status: 401 })));
    const r = await call("POST", "/api/auth/email", { email: "a@x.com" });
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toMatch(/re_test|401/);
  });
});

describe("one account per email", () => {
  const googleLogin = async (email, sub = "123") => {
    env.GOOGLE_CLIENT_ID = "cid"; env.GOOGLE_CLIENT_SECRET = "secret";
    const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const idToken = `x.${b64({ iss: "https://accounts.google.com", aud: "cid", sub, email, email_verified: true, exp: Date.now() / 1000 + 600 })}.y`;
    const res = await googleCallback(env,
      new Request(`${PROD}/api/auth/callback?state=s&code=c`, { headers: { cookie: "rt_oauth_state=s" } }),
      new URL(`${PROD}/api/auth/callback?state=s&code=c`),
      async () => new Response(JSON.stringify({ id_token: idToken })));
    return res.headers.getSetCookie().find((c) => c.startsWith("rt_session=")).split(";")[0];
  };

  it("Google and email link reach the same account and the same data", async () => {
    const g = await googleLogin("Jane@Example.com");
    expect((await call("PUT", "/api/skills", { skills: ["Go", "Redis"] }, { cookie: g })).status).toBe(200);
    const e = await emailSignIn("jane@example.com");
    expect(users()).toHaveLength(1);
    expect((await call("GET", "/api/bank", undefined, { cookie: e })).body.skills).toEqual(["Go", "Redis"]);
  });

  it("existing Google accounts (old id format) are kept and found by email", async () => {
    env.DB.raw.prepare("INSERT INTO users (id, email, created_at, last_seen_at) VALUES ('google:999', 'old@example.com', ?, ?)")
      .run(new Date().toISOString(), new Date().toISOString());
    env.DB.raw.prepare("INSERT INTO skills (user_id, seq, skill) VALUES ('google:999', 1, 'Kotlin')").run();
    const e = await emailSignIn("old@example.com");
    expect((await call("GET", "/api/bank", undefined, { cookie: e })).body.skills).toEqual(["Kotlin"]);
    expect(users()).toEqual([{ id: "google:999", email: "old@example.com" }]);
  });

  it("the user cap counts people, not sign-in methods", async () => {
    env.MAX_USERS = "1";
    await googleLogin("jane@example.com");
    await emailSignIn("jane@example.com"); // same person, not a second account
    expect(users()).toHaveLength(1);
  });
});

describe("privacy for sign-in links", () => {
  it("deleting the account removes its sign-in links", async () => {
    const c = await emailSignIn("a@x.com");
    await call("POST", "/api/auth/email", { email: "a@x.com" });
    expect((await call("POST", "/api/account/delete", { confirm: "DELETE" }, { cookie: c })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM login_links").get().n).toBe(0);
  });

  it("daily cleanup removes links older than a day; IPs are stored hashed", async () => {
    await call("POST", "/api/auth/email", { email: "a@x.com" }, { ip: "203.0.113.7" });
    const row = env.DB.raw.prepare("SELECT ip_hash FROM login_links").get();
    expect(row.ip_hash).not.toContain("203.0.113.7");
    env.DB.raw.prepare("UPDATE login_links SET created_at = ?").run(new Date(Date.now() - 2 * 864e5).toISOString());
    expect((await runCleanup(env)).oldLoginLinks).toBe(1);
  });
});
