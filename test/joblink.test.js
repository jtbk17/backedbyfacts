// Phase 2b, R12.2: reading a job from a link. AT-2.25 (safety), AT-2.26
// (supported sites, with recorded responses). No real network.
import { describe, it, expect, beforeEach } from "vitest";
import { checkJobUrl, readJobLink, htmlToText, UNREADABLE, MAX_BYTES } from "../src/joblink.js";
import worker from "../src/index.js";
import { createD1 } from "./d1-shim.js";
import { clearConfigCache } from "../src/config.js";

const LONG = "You will analyse sales data, build dashboards in Tableau and present findings to stakeholders. ".repeat(5);

/** A fake fetch that serves `pages` (url → {status, headers, body}) and records every call. */
function fakeFetch(pages) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const p = pages[url];
    if (!p) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    if (p.delay) await new Promise((r, rej) => { const t = setTimeout(r, p.delay); init.signal.addEventListener("abort", () => { clearTimeout(t); rej(new Error("aborted")); }); });
    return new Response(p.body ?? "", { status: p.status || 200, headers: { "content-type": "text/html", ...(p.headers || {}) } });
  };
  f.calls = calls;
  return f;
}
const reason = async (p) => { try { await p; return "ok"; } catch (e) { expect(e.message).toBe(UNREADABLE); return e.extra.reason; } };

describe("AT-2.25 unsafe links are refused without any fetch", () => {
  const bad = [
    ["http://localhost/job", "local_host"],
    ["http://127.0.0.1/job", "ip_address"],
    ["http://10.0.0.5/job", "ip_address"],
    ["http://192.168.1.1/job", "ip_address"],
    ["http://169.254.169.254/latest/meta-data", "ip_address"],
    ["http://[::1]/job", "ip_address"],
    ["http://2130706433/", "ip_address"],
    ["http://0x7f000001/", "ip_address"],
    ["https://jobs.example.com:8443/job", "port"],
    ["file:///etc/passwd", "scheme"],
    ["ftp://jobs.example.org/job", "scheme"],
    ["https://user:pw@jobs.acme.sg/x", "credentials"],
    ["https://printer.local/job", "local_host"],
    ["https://wiki.corp.internal/job", "local_host"],
    ["https://intranet/job", "local_host"],
    ["not a link", "not_a_link"],
  ];
  it.each(bad)("%s → %s", async (url, why) => {
    const f = fakeFetch({});
    expect(await reason(readJobLink(url, f))).toBe(why);
    expect(f.calls).toHaveLength(0);
  });

  it("a redirect to an unsafe address is refused, and redirects are capped at 3", async () => {
    const f = fakeFetch({ "https://jobs.acme.sg/a": { status: 302, headers: { location: "http://169.254.169.254/" } } });
    expect(await reason(readJobLink("https://jobs.acme.sg/a", f))).toBe("ip_address");
    expect(f.calls.map((c) => c.url)).toEqual(["https://jobs.acme.sg/a"]);
    expect(f.calls[0].init.redirect).toBe("manual");
    const loop = fakeFetch(Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`https://jobs.acme.sg/${i}`, { status: 301, headers: { location: `/${i + 1}` } }])));
    expect(await reason(readJobLink("https://jobs.acme.sg/0", loop))).toBe("too_many_redirects");
    expect(loop.calls).toHaveLength(4);
  });

  it("no cookies or credentials are sent", async () => {
    const f = fakeFetch({ "https://jobs.acme.sg/x": { body: `<main>${LONG}</main>` } });
    await readJobLink("https://jobs.acme.sg/x", f);
    const h = f.calls[0].init.headers;
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("cookie");
    expect(f.calls[0].init.credentials).toBeUndefined();
  });

  it("checkJobUrl accepts ordinary public links", () => {
    expect(checkJobUrl("https://www.mycareersfuture.gov.sg/job/x-0123456789abcdef0123456789abcdef").hostname).toBe("www.mycareersfuture.gov.sg");
    expect(checkJobUrl("http://careers.acme.com.sg/jobs/42").hostname).toBe("careers.acme.com.sg");
  });
});

describe("AT-2.26 supported sites (recorded responses)", () => {
  it("MyCareersFuture: the public data feed is called with the id from the link", async () => {
    const id = "a47ffbb8dcfc6e71cb55646e6693d2b3";
    const f = fakeFetch({ [`https://api.mycareersfuture.gov.sg/v2/jobs/${id}`]: {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Data Analyst", postedCompany: { name: "Kopi Analytics Pte Ltd" }, description: `<p><strong>Job Description</strong></p><ul><li>Build dashboards &amp; reports</li></ul><p>${LONG}</p>` }),
    } });
    const r = await readJobLink(`https://www.mycareersfuture.gov.sg/job/information-technology/data-analyst-kopi-${id}`, f);
    expect(r).toMatchObject({ site: "mycareersfuture", title: "Data Analyst", company: "Kopi Analytics Pte Ltd" });
    expect(r.text).toMatch(/^Job Description\n+- Build dashboards & reports\n/);
    expect(f.calls).toHaveLength(1);
  });

  it("Greenhouse and Lever: their public job feeds", async () => {
    const gh = fakeFetch({ "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123": {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Marketing Executive", content: `&lt;p&gt;${LONG}&lt;/p&gt;` }),
    } });
    expect(await readJobLink("https://job-boards.greenhouse.io/acme/jobs/123", gh)).toMatchObject({ site: "greenhouse", title: "Marketing Executive" });
    const uuid = "6ed76ce8-4156-4b60-b120-403538bd66cd";
    const lv = fakeFetch({ [`https://api.lever.co/v0/postings/kopi/${uuid}`]: {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Ops Associate", descriptionPlain: LONG, lists: [{ text: "Requirements", content: "<li>Excel</li><li>SQL</li>" }], additionalPlain: "" }),
    } });
    const r = await readJobLink(`https://jobs.lever.co/kopi/${uuid}`, lv);
    expect(r).toMatchObject({ site: "lever", title: "Ops Associate", company: "kopi" });
    expect(r.text).toMatch(/Requirements\n- Excel\n- SQL/);
  });

  it("a page with JobPosting structured data → its description; otherwise readable page text", async () => {
    const ld = { "@context": "https://schema.org", "@graph": [{ "@type": "Organization" }, { "@type": "JobPosting", title: "Analyst", hiringOrganization: { name: "Acme" }, description: `<p>${LONG}</p>` }] };
    const f = fakeFetch({
      "https://careers.acme.sg/1": { body: `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><nav>Menu</nav>Other</body></html>` },
      "https://careers.acme.sg/2": { body: `<html><body><nav>Home Jobs</nav><script>alert(1)</script><main><h1>Analyst</h1><p>${LONG}</p></main><footer>© Acme</footer></body></html>` },
    });
    expect(await readJobLink("https://careers.acme.sg/1", f)).toMatchObject({ site: "page", title: "Analyst", company: "Acme" });
    const r = await readJobLink("https://careers.acme.sg/2", f);
    expect(r.text).toMatch(/^Analyst\n/);
    expect(r.text).not.toMatch(/Menu|alert|© Acme|Home Jobs/);
  });

  it("LinkedIn and JobStreet links are never fetched", async () => {
    for (const url of ["https://www.linkedin.com/jobs/view/4488206225", "https://sg.linkedin.com/jobs/view/1", "https://lnkd.in/abc", "https://sg.jobstreet.com/job/123", "https://www.jobstreet.com.sg/job/1"]) {
      const f = fakeFetch({});
      expect(await reason(readJobLink(url, f))).toBe("blocked_site");
      expect(f.calls).toHaveLength(0);
    }
  });

  it("a timeout, a 3 MB page, a 403, a PDF, or too little text → the copy-and-paste message", async () => {
    const big = "x".repeat(MAX_BYTES + 10);
    const f = fakeFetch({
      "https://slow.acme.sg/": { delay: 6000, body: LONG },
      "https://big.acme.sg/": { body: big },
      "https://bighdr.acme.sg/": { body: "x", headers: { "content-length": String(3 * 1024 * 1024) } },
      "https://blocked.acme.sg/": { status: 403, body: "no" },
      "https://pdf.acme.sg/": { body: "%PDF", headers: { "content-type": "application/pdf" } },
      "https://thin.acme.sg/": { body: "<div id=app></div>" },
    });
    expect(await reason(readJobLink("https://big.acme.sg/", f))).toBe("too_big");
    expect(await reason(readJobLink("https://bighdr.acme.sg/", f))).toBe("too_big");
    expect(await reason(readJobLink("https://blocked.acme.sg/", f))).toBe("status_403");
    expect(await reason(readJobLink("https://pdf.acme.sg/", f))).toBe("not_a_page");
    expect(await reason(readJobLink("https://thin.acme.sg/", f))).toBe("too_little_text");
    expect(await reason(readJobLink("https://slow.acme.sg/", f))).toBe("timeout");
  }, 10_000);

  it("htmlToText decodes entities and keeps lists readable", () => {
    expect(htmlToText("<p>R&amp;D &#8211; 5&nbsp;days</p><ul><li>One</li><li>Two</li></ul>")).toBe("R&D – 5 days\n\n- One\n- Two");
  });
});

describe("POST /api/job-link", () => {
  const ORIGIN = "http://localhost:8787";
  let env;
  beforeEach(() => {
    clearConfigCache();
    env = { DB: createD1(), DEV_LOGIN: "1", ASSETS: { fetch: async () => new Response("ok") },
      JOB_FETCH: fakeFetch({ "https://careers.acme.sg/1": { body: `<main><h1>Analyst</h1><p>${LONG}</p></main>` } }) };
  });
  const call = async (cookie, body) => {
    const res = await worker.fetch(new Request(ORIGIN + "/api/job-link", { method: "POST", headers: { origin: ORIGIN, cookie, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() };
  };
  const login = async (email) => (await worker.fetch(new Request(ORIGIN + "/api/auth/dev", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email }) }), env)).headers.get("set-cookie").split(";")[0];

  it("returns the text for the paste box; failures get the friendly message; 10 links an hour", async () => {
    const jane = await login("jane@example.com");
    const ok = await call(jane, { url: "https://careers.acme.sg/1" });
    expect(ok.status).toBe(200);
    expect(ok.body.text).toMatch(/^Analyst\n/);
    const li = await call(jane, { url: "https://www.linkedin.com/jobs/view/1" });
    expect(li).toEqual({ status: 422, body: { error: { code: "link_unreadable", message: UNREADABLE, reason: "blocked_site" } } });
    for (let i = 0; i < 8; i++) expect((await call(jane, { url: "https://careers.acme.sg/1" })).status).toBe(200);
    expect((await call(jane, { url: "https://careers.acme.sg/1" })).status).toBe(429);
    // Results are logged without the link or any text.
    const props = env.DB.raw.prepare("SELECT properties FROM events WHERE name = 'job_link_result'").all().map((r) => r.properties).join(" ");
    expect(props).not.toMatch(/acme|linkedin|Analyst/);
  });

  it("needs a session", async () => {
    expect((await call("", { url: "https://careers.acme.sg/1" })).status).toBe(401);
  });
});
