// Public website script (home, how it works, guides, FAQ, privacy). Never
// loaded by the app at /app.
//  1. Old links: "/#/tailor" (before the app moved) → "/app#/tailor".
//  2. Google Analytics 4 with Consent Mode v2, "advanced": Google's script
//     loads, but analytics cookies stay off until the visitor clicks Accept
//     (declined visitors only send cookieless pings). The choice is kept in a
//     first-party cookie, bbf_consent, which our server also reads before it
//     sends the app's few event names to GA4.
//  3. The cookie banner and the "Cookie settings" link.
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
  gtag("consent", "default", {
    ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied",
    analytics_storage: choice === "granted" ? "granted" : "denied",
  });
  if (id) {
    gtag("js", new Date());
    gtag("config", id);
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
    document.head.appendChild(s);
  }

  document.addEventListener("DOMContentLoaded", function () {
    var banner = document.querySelector(".consent");
    if (banner && id && !choice) banner.hidden = false;
    document.addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("[data-consent],[data-cookie-settings],[data-event]") : null;
      if (!t) return;
      if (t.hasAttribute("data-consent")) {
        var v = t.getAttribute("data-consent") === "granted" ? "granted" : "denied";
        write(v);
        gtag("consent", "update", { analytics_storage: v });
        if (banner) banner.hidden = true;
      } else if (t.hasAttribute("data-cookie-settings")) {
        if (banner) { banner.hidden = false; var b = banner.querySelector("button"); if (b) b.focus(); }
      } else if (id) {
        gtag("event", t.getAttribute("data-event"));
      }
    });
  });
})();
