/* Intent Calls ad units — embed script.
   Usage:  <div data-ic-units data-page="1" data-pid="P001"></div>
           <script async src="https://intentcalls.com/u/units.js"></script>
   Optional: data-s1 … data-s5 (your sub IDs), data-src="hosted" (only on Intent Calls hosted pages). */
(function () {
  var API = "https://hobdvsauyrtekgsyzlvm.supabase.co/functions/v1/units";
  var ICON = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    car: '<path d="M5 17h14v-5l-2-5H7l-2 5z"/><circle cx="7.5" cy="17" r="1.5"/><circle cx="16.5" cy="17" r="1.5"/>',
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    roof: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    cash: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>',
    book: '<path d="M4 5h7v14H4z"/><path d="M13 5h7v14h-7z"/>',
    code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
    scale: '<path d="M12 4v16M5 20h14M6 8h12M6 8l-3 6h6zM18 8l-3 6h6z"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/>',
    shield: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>',
    spark: '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
    pulse: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
    arrow: '<path d="M9 6l6 6-6 6"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'
  };
  var TINT = [["#fef3c7", "#b45309"], ["#dbeafe", "#1d4ed8"], ["#ede9fe", "#6d28d9"], ["#fce7f3", "#be185d"], ["#e0f2fe", "#0369a1"], ["#dcfce7", "#15803d"]];
  var SOLID = ["#c2410c", "#1d4ed8", "#6d28d9", "#be185d", "#0f766e", "#0f172a"];
  var CAT = ["Home", "Legal", "Money", "Education", "Services", "Business"];
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var svg = function (name, size, sw) { return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (sw || 2) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[name] || ICON.arrow) + "</svg>"; };

  var CSS = ":host{all:initial;display:block}*{box-sizing:border-box}" +
    ".w{font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:560px;margin:0 auto;padding:20px 16px;display:flex;flex-direction:column;gap:14px}" +
    "a{text-decoration:none;color:inherit}h2{margin:0;font-size:24px;line-height:1.2;font-weight:800}" +
    ".lbl{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#4b5563}" +
    ".ty{display:flex;align-items:center;gap:12px;padding:12px 14px;background:#ecfdf5;border-radius:14px;font-size:14px;color:#166534}.ty b{display:block;font-size:16px;color:#111827}" +
    ".ck{width:36px;height:36px;border-radius:18px;background:#15803d;color:#fff;display:flex;align-items:center;justify-content:center;flex-shrink:0}" +
    ".ft{font-size:11px;color:#4b5563;text-align:center}" +
    /* A grid */
    ".A .g{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.A .t{display:flex;flex-direction:column;gap:8px;padding:14px;border:1px solid #e5e7eb;border-radius:14px;min-height:104px}.A .t:hover{border-color:#1d4ed8}" +
    ".ic{width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0}.tt{font-weight:700;font-size:15px}.st{font-size:12px;color:#4b5563}" +
    /* B list */
    ".B .g{display:flex;flex-direction:column;border-top:1px solid #e5e7eb}.B .t{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 4px;border-bottom:1px solid #e5e7eb;color:#1a0dab}.B .tt{font-size:17px;font-weight:600}.B .t:hover .tt{text-decoration:underline}" +
    ".sb{display:flex;align-items:center;gap:10px;height:46px;padding:0 16px;border:1px solid #d1d5db;border-radius:23px;box-shadow:0 1px 4px rgba(0,0,0,.08);font-size:15px;color:#4b5563}" +
    /* C buttons */
    ".C{background:#f8fafc}.C .g{display:flex;flex-direction:column;gap:12px}.C .t{display:flex;align-items:center;justify-content:space-between;min-height:58px;padding:0 22px;border-radius:14px;color:#fff;font-size:18px;font-weight:800}.C .t:hover{filter:brightness(1.08)}.C h2,.C .ctr{text-align:center}" +
    /* D question */
    ".D{background:#eef2ff;border-radius:18px}.D .card{display:flex;flex-direction:column;gap:12px;padding:20px 16px;background:#fff;border-radius:18px;box-shadow:0 6px 20px rgba(30,41,59,.1)}.D .bar{height:6px;border-radius:3px;background:#e0e7ff}.D .bar i{display:block;width:85%;height:6px;border-radius:3px;background:#4338ca}" +
    ".D .g{display:flex;flex-direction:column;gap:10px}.D .t{display:flex;align-items:center;gap:12px;min-height:46px;padding:0 16px;border:2px solid #e5e7eb;border-radius:12px;font-size:16px;font-weight:600}.D .t:hover{border-color:#4338ca}.D .rd{width:18px;height:18px;border-radius:9px;border:2px solid #9ca3af;flex-shrink:0}" +
    /* E trending */
    ".E{background:#0b1120;color:#f8fafc;border-radius:16px}.E .lbl{color:#fdba74}.E .ft,.E .st{color:#94a3b8}.E .g{display:flex;flex-direction:column;gap:8px}.E .t{display:flex;align-items:center;gap:14px;padding:11px 14px;border-radius:12px;background:#111a2e}.E .t:hover{background:#1e293b}.E .n{font-size:22px;font-weight:900;color:#f97316;width:24px}.E .hot{font-size:11px;font-weight:700;color:#0b1120;background:#fdba74;padding:4px 8px;border-radius:6px}" +
    /* F articles */
    ".F .g{display:flex;flex-direction:column;gap:8px}.F .t{display:flex;gap:12px;align-items:center;padding-bottom:10px;border-bottom:1px solid #e5e7eb}.F .t:hover .tt{color:#1d4ed8}.F .ic{width:60px;height:60px}.F .cat{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}.F .hd{display:flex;align-items:baseline;justify-content:space-between;border-bottom:2px solid #111827;padding-bottom:8px}.F h2{font-family:Georgia,'Source Serif 4',serif}";

  /* Optional page style: {accent,bg,text,size:sm|md|lg|xl,radius:square|rounded|pill} */
  var HEX = /^#[0-9a-fA-F]{6}$/;
  function styleCss(st) {
    st = st || {}; var c = "", k = { sm: 0.88, md: 1, lg: 1.15, xl: 1.3 }[st.size] || 1;
    if (k !== 1) c += "h2{font-size:" + Math.round(24 * k) + "px!important}.tt{font-size:" + Math.round(15 * k) + "px!important}.B .tt{font-size:" + Math.round(17 * k) + "px!important}.st{font-size:" + Math.round(12 * k) + "px!important}.C .t,.D .t{font-size:" + Math.round(17 * k) + "px!important}.C .t{min-height:" + Math.round(58 * k) + "px}.lbl,.ft{font-size:" + Math.round(11 * k) + "px}";
    var a = HEX.test(st.accent || "") ? st.accent : "";
    if (a) c += ".C .t{background:" + a + "!important}.ic{background:" + a + "1f!important;color:" + a + "!important}.A .t:hover,.D .t:hover{border-color:" + a + "}.D .bar i{background:" + a + "}.E .n,.F .cat{color:" + a + "!important}.B .t{color:" + a + "}.E .hot{background:" + a + ";color:#fff}";
    if (HEX.test(st.bg || "")) c += ".w{background:" + st.bg + "!important;border-radius:16px}.D .card{background:" + st.bg + "}";
    if (HEX.test(st.text || "")) c += ".w,h2,.tt{color:" + st.text + "!important}.C .t .tt{color:#fff!important}";
    var r = { square: 0, rounded: 14, pill: 999 }[st.radius];
    if (r != null) c += ".t,.ic,.sb{border-radius:" + Math.min(r, r === 999 ? 999 : r) + "px!important}" + (r === 999 ? ".A .t,.F .t{border-radius:22px!important}.ic{border-radius:50%!important}" : "");
    return c;
  }
  function tiles(L, d) {
    return d.units.map(function (u, i) {
      var t = TINT[i % 6], a = ' href="' + esc(u.href) + '" rel="sponsored noopener" data-u="' + u.unit + '"';
      var sub = u.subtitle ? '<span class="st">' + esc(u.subtitle) + "</span>" : "";
      if (L === "B") return "<a class=t" + a + '><span style="display:flex;flex-direction:column;gap:3px"><span class=tt>' + esc(u.title) + "</span>" + sub + "</span>" + svg("arrow", 20, 2.5) + "</a>";
      if (L === "C") return "<a class=t" + a + ' style="background:' + SOLID[i % 6] + '">' + esc(u.title) + "<span aria-hidden=true>→</span></a>";
      if (L === "D") return "<a class=t" + a + "><span class=rd></span>" + esc(u.title) + "</a>";
      if (L === "E") return "<a class=t" + a + "><span class=n>" + (i + 1) + '</span><span style="flex:1;display:flex;flex-direction:column;gap:2px"><span class=tt style="font-size:16px">' + esc(u.title) + "</span>" + sub + "</span>" + (i < 2 ? "<span class=hot>HOT</span>" : "") + "</a>";
      if (L === "F") return "<a class=t" + a + '><span class=ic style="background:' + t[0] + ";color:" + t[1] + '">' + svg(u.icon, 28) + '</span><span style="display:flex;flex-direction:column;gap:4px"><span class=cat style="color:' + t[1] + '">' + esc(u.subtitle || CAT[i % 6]) + '</span><span class=tt style="line-height:1.3">' + esc(u.title) + "</span></span></a>";
      return "<a class=t" + a + '><span class=ic style="background:' + t[0] + ";color:" + t[1] + '">' + svg(u.icon, 22) + "</span><span class=tt>" + esc(u.title) + "</span>" + sub + "</a>";
    }).join("");
  }
  function render(el, d, preview) {
    var L = d.layout, head = esc(d.headline);
    var st0 = d.style || {}, ty = d.thanks ? '<div class=ty><span class=ck>' + svg("check", 20, 3) + "</span><span><b>" + esc(st0.ty_title || "You're all set!") + "</b>" + esc(st0.ty_text || "Thanks — we got your info.") + "</span></div>" : "";
    var g = '<div class=g>' + tiles(L, d) + "</div>", top;
    if (L === "B") top = ty + '<div class=sb>' + svg("search", 18) + "Related searches</div><div class=lbl>Sponsored searches</div>" + g;
    else if (L === "C") top = ty + "<h2>" + (d.thanks ? "Before you go…" : head) + '</h2><div class="st ctr">Pick a topic to see today\'s top options.</div><div class="lbl ctr">Sponsored</div>' + g;
    else if (L === "D") top = ty + '<div class=card><div class=lbl style="display:flex;justify-content:space-between"><span>' + (d.thanks ? "Bonus question" : "Quick question") + "</span><span>Sponsored</span></div><div class=bar><i></i></div><h2 style=\"font-size:21px\">What could you use help with this month?</h2>" + g + '<div class=st style="text-align:center">Tap one to see options</div></div>';
    else if (L === "E") top = ty + "<div class=lbl>Trending now · Sponsored</div><h2 style=\"font-size:26px\">What people are searching today</h2>" + g;
    else if (L === "F") top = ty + '<div class=hd><h2>Recommended for you</h2><span class=lbl>Sponsored</span></div>' + g;
    else top = ty + "<div class=lbl>Sponsored · Trending today</div><h2>" + head + '</h2><div class=st style="font-size:14px">Tap a topic to explore options.</div>' + g;
    var root = el.shadowRoot || el.attachShadow({ mode: "open" });
    root.innerHTML = "<style>" + CSS + styleCss(d.style) + "</style><div class='w " + L + "' role=region aria-label='Sponsored links'>" + top + "<div class=ft>Ads · Sponsored links</div></div>";
    if (preview) { root.querySelectorAll("a").forEach(function (a) { a.removeAttribute("href"); a.style.cursor = "inherit"; }); return; }
    track(root, d.imp);
  }
  /* Admin preview: draws a layout from draft data. No tracking, no live links. */
  window.ICUnits = { preview: function (el, d) { render(el, d, true); } };
  function track(root, imp) {
    var seen = {}, queue = [], timer = null;
    var flush = function () { timer = null; if (!queue.length) return; var body = JSON.stringify({ imp: imp, units: queue.splice(0) });
      try { if (!(navigator.sendBeacon && navigator.sendBeacon(API, new Blob([body], { type: "text/plain" })))) fetch(API, { method: "POST", body: body, keepalive: true, headers: { "content-type": "text/plain" } }); } catch (e) {} };
    var mark = function (id) { if (seen[id]) return; seen[id] = 1; queue.push(+id); if (!timer) timer = setTimeout(flush, 800); };
    var links = root.querySelectorAll("a[data-u]");
    if (!("IntersectionObserver" in window)) { links.forEach(function (a) { mark(a.dataset.u); }); return; }
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting && e.intersectionRatio >= 0.5) { mark(e.target.dataset.u); io.unobserve(e.target); } }); }, { threshold: [0.5] });
    links.forEach(function (a) { io.observe(a); });
    addEventListener("pagehide", flush);
  }
  function boot(el) {
    if (el.__ic) return; el.__ic = 1;
    var q = new URLSearchParams({ o: el.dataset.page || "1", p: el.dataset.pid || "", src: el.dataset.src === "hosted" ? "hosted" : "embed" });
    for (var n = 1; n <= 5; n++) if (el.dataset["s" + n]) q.set("s" + n, el.dataset["s" + n]);
    fetch(API + "?" + q.toString()).then(function (r) { return r.json(); }).then(function (d) { if (d && d.units) render(el, d); }).catch(function () {});
  }
  var run = function () { document.querySelectorAll("[data-ic-units]").forEach(boot); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run); else run();
})();
