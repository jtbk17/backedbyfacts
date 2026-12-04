// Shared analytics and consent script. Loaded on the public website (home,
// how it works, guides, FAQ, privacy) AND on the app at /app.
//  1. Old links: "/#/tailor" (before the app moved) → "/app#/tailor".
//  2. Google Analytics 4 with Consent Mode v2: on unless the visitor declines;
//     in the EEA, UK and Switzerland off until they accept (declined or
//     not-yet-accepted visitors only send cookieless pings). The choice is
//     kept in a first-party cookie, bbf_consent; our server sends the app's few
//     event names only when GA's own _ga cookie exists and the visitor hasn't
//     declined.
//  3. The cookie banner and the "Cookie settings" link.
//  4. The sticky "Get started free" button.
//  5. cta_click events for links into the app (see docs/analytics/README.md).
//
// Two persistent per-browser switches (independent of each other):
//
//  bbf_internal=1 (cookie, 1 year)  — marks owner/staff devices so their hits
//    are tagged traffic_type=internal and removed by GA4's Internal Traffic
//    filter. Set via the Admin page, /?bbf_internal=on, or /?bbf_internal=off
//    to clear. Stays on until explicitly cleared.
//
//  bbf_debug=1 (cookie, 1 day) — marks a browser for GA4 DebugView so every
//    g/collect hit carries _dbg=1. Set via /?bbf_debug=on; clear with
//    /?bbf_debug=off. Three methods are used together to cover all replay paths:
//    gtag("set",{debug_mode:true}) globally before the config, debug_mode:true
//    in the config object, and &debug_mode=1 on the script URL. Also applied to
//    server-side Measurement Protocol events by src/analytics.js.
//    If the Internal Traffic filter is Active, switch it to Testing first or
//    debug hits will be filtered before they reach DebugView.
(function () {
  if (location.pathname === "/" && location.hash.indexOf("#/") === 0) {
    location.replace("/app" + location.hash);
    return;
  }

  var COOKIE = "bbf_consent";
  var read = function () {
    var m = document.cookie.match(/(?:^|;\s*)bbf_consent=(granted|denied)/);
    return m ? m[1] : null;
  };
  var write = function (v) {
    document.cookie = COOKIE + "=" + v + "; Path=/; Max-Age=31536000; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
  };

  var meta = document.querySelector('meta[name="ga-id"]');
  var id = meta && /^G-[A-Z0-9]+$/.test(meta.content) ? meta.content : null;
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;
  var choice = read();
  // Owner decision 2026-11-29: analytics on by default with an easy opt-out,
  // except in the EEA, UK and Switzerland, where it stays off until the visitor
  // accepts (Google's EU User Consent Policy). Google applies the region-specific
  // default by the visitor's location; it wins over the general one.
  // Advertising storage is always off.
  var EUROPE = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
    "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
    "IS", "LI", "NO", "GB", "CH"];
  var NO_ADS = { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" };
  gtag("consent", "default", Object.assign({}, NO_ADS, { analytics_storage: choice === "denied" ? "denied" : "granted" }));
  gtag("consent", "default", Object.assign({}, NO_ADS, { region: EUROPE, analytics_storage: choice === "granted" ? "granted" : "denied" }));
  // Staff devices (owner request 2026-12-02): /?bbf_internal=on marks this browser,
  // /?bbf_internal=off unmarks it (the admin page also marks it). Marked visits are
  // sent as traffic_type "internal", which GA4's internal-traffic filter removes.
  var flag = /[?&]bbf_internal=(on|off)(?:&|$)/.exec(location.search);
  if (flag) {
    document.cookie = "bbf_internal=" + (flag[1] === "on" ? "1; Max-Age=31536000" : "0; Max-Age=0") + "; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
  }
  var internal = /(?:^|;\s*)bbf_internal=1/.test(document.cookie);
  // GA4 DebugView (owner brief 2026-12-03): /?bbf_debug=on marks this browser for one day,
  // so its website events (and its app events, sent by our server) show in DebugView.
  // /?bbf_debug=off unmarks it. Other visitors are never in debug mode.
  var dbg = /[?&]bbf_debug=(on|off)(?:&|$)/.exec(location.search);
  if (dbg) {
    document.cookie = "bbf_debug=" + (dbg[1] === "on" ? "1; Max-Age=86400" : "0; Max-Age=0") + "; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
  }
  var debug = /(?:^|;\s*)bbf_debug=1/.test(document.cookie);
  if (id) {
    gtag("js", new Date());
    // For DebugView, debug_mode must be set in THREE places so it survives every
    // replay path. (a) gtag("set") sets it globally *before* any config fires —
    // this ensures the page_view the config fires inherits debug_mode even if the
    // GTM-linked Google Tag container later processes its own config without it.
    // (b) debug_mode in the config object is the documented approach and covers
    // the initial page_view directly. (c) &debug_mode=1 on the script URL covers
    // any events fired during script initialisation before the dataLayer is
    // replayed.  All three are set only when bbf_debug=1; none when it isn't.
    if (debug) gtag("set", { debug_mode: true });
    var cfg = {};
    if (internal && !debug) cfg.traffic_type = "internal";
    if (debug) cfg.debug_mode = true;
    // /app: server-side events (POST /api/pv) handle all hash-route page_views.
    // Suppress the automatic page_view here to avoid a duplicate for the /app
    // shell URL. Marketing pages send their own page_view as normal.
    if (location.pathname === "/app" || location.pathname.startsWith("/app/")) {
      cfg.send_page_view = false;
    }
    gtag("config", id, cfg);
    // Google's script (~180 KB) loads only after the page has finished loading,
    // so it never competes with the page's own text and pictures (PageSpeed).
    // Consent settings, the page view and any clicks wait in dataLayer and are
    // sent when it arrives. A visitor who leaves within a second or so may not
    // be counted.
    var loadGa = function () {
      var s = document.createElement("script");
      s.async = true;
      s.src = "https://www.googletagmanager.com/gtag/js?id=" + id + (debug ? "&debug_mode=1" : "");
      document.head.appendChild(s);
    };
    if (document.readyState === "complete") setTimeout(loadGa, 0);
    else window.addEventListener("load", function () { setTimeout(loadGa, 0); });
  }

  document.addEventListener("DOMContentLoaded", function () {
    var banner = document.querySelector(".consent");
    if (banner && id && !choice) banner.hidden = false;

    // Mobile nav toggle
    var menuBtn = document.querySelector(".menu-toggle");
    var siteNav = document.getElementById("site-nav");
    if (menuBtn && siteNav) {
      menuBtn.addEventListener("click", function () {
        var open = siteNav.classList.toggle("is-open");
        menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
        menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      });
      document.addEventListener("click", function (e) {
        if (!siteNav.classList.contains("is-open")) return;
        if (!menuBtn.contains(e.target) && !siteNav.contains(e.target)) {
          siteNav.classList.remove("is-open");
          menuBtn.setAttribute("aria-expanded", "false");
          menuBtn.setAttribute("aria-label", "Open menu");
        }
      });
    }

    // Sticky "Get started free": shown once the header's own button has scrolled
    // out of view, hidden again over the footer (which has its own button).
    var sticky = document.querySelector(".sticky-cta");
    var headCta = document.querySelector(".site-cta");
    var foot = document.querySelector(".site-footer");
    if (sticky && headCta && foot && "IntersectionObserver" in window) {
      var headSeen = true, footSeen = false;
      var sync = function () { sticky.hidden = headSeen || footSeen; };
      new IntersectionObserver(function (es) { headSeen = es[0].isIntersecting; sync(); }).observe(headCta);
      new IntersectionObserver(function (es) { footSeen = es[0].isIntersecting; sync(); }).observe(foot);
    }
    document.addEventListener("click", function (e) {
      // cta_click: any link into the app. Text, where it is on the page, and the page;
      // never anything the visitor typed. Only sent if GA is set up (consent rules above).
      var cta = e.target.closest ? e.target.closest("a[href]") : null;
      if (cta && id && /^\/app(?:[#?/]|$)/.test(cta.getAttribute("href"))) {
        var where = cta.closest("[data-cta-location]");
        var loc = where ? where.getAttribute("data-cta-location")
          : cta.closest(".hero") ? "hero" : cta.closest(".site-top") ? "header" : cta.closest(".site-footer") ? "footer" : "body";
        gtag("event", "cta_click", { cta_text: (cta.textContent || "").replace(/\s+/g, " ").trim().slice(0, 100), cta_location: loc, page_path: location.pathname });
      }
      var t = e.target.closest ? e.target.closest("[data-consent],[data-cookie-settings]") : null;
      if (!t) return;
      if (t.hasAttribute("data-consent")) {
        var v = t.getAttribute("data-consent") === "granted" ? "granted" : "denied";
        write(v);
        gtag("consent", "update", { analytics_storage: v });
        if (banner) banner.hidden = true;
      } else if (t.hasAttribute("data-cookie-settings")) {
        if (banner) { banner.hidden = false; var b = banner.querySelector("button"); if (b) b.focus(); }
      }
    });
  });
})();
