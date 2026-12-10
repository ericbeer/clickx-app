// Ad units: picks which ad shows in each unit and logs served / viewed impressions.
// GET  /units?o={page id}&p={partner id}&src=embed|hosted&s1..s5&kw  -> JSON for the page
// POST /units  {imp, units:[unit_id,...]}                             -> logs viewed
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GO = "https://go.clickxtech.com/";
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|monitor/i;
const LAYOUTS = ["A", "B", "C", "D", "E", "F"];

// cache config for 60s per isolate
let cache: { at: number; pages: Map<number, any>; partners: Set<string>; strike: RegExp } | null = null;
async function config() {
  if (cache && Date.now() - cache.at < 60_000) return cache;
  const [pg, un, ad, pr, sw] = await Promise.all([
    sb.from("ad_pages").select("*").eq("status", "active"),
    sb.from("ad_units").select("*"),
    sb.from("unit_ads").select("*").eq("status", "active"),
    sb.from("partners").select("id,status").eq("status", "active"),
    sb.from("settings").select("value").eq("key", "unit_strike_words"),
  ]);
  const pages = new Map<number, any>();
  for (const p of pg.data || []) pages.set(p.id, { ...p, units: [] as any[] });
  for (const u of (un.data || []).sort((a, b) => a.slot - b.slot)) {
    const p = pages.get(u.page_id); if (!p) continue;
    const ads = (ad.data || []).filter((a) => a.unit_id === u.id);
    if (ads.length) p.units.push({ ...u, ads });
  }
  const words: string[] = ((sw.data?.[0]?.value as string[]) || ["free"]).map((w) => String(w).replace(/[^a-z0-9 ]/gi, "")).filter(Boolean);
  const strike = new RegExp("\\b(" + (words.length ? words : ["free"]).join("|") + ")\\b", "i");
  cache = { at: Date.now(), pages, partners: new Set((pr.data || []).map((x) => x.id)), strike };
  return cache;
}
const pick = <T>(items: T[], w: (x: T) => number): T => {
  const ws = items.map((x) => Math.max(0, w(x) || 0));
  let tot = ws.reduce((a, b) => a + b, 0);
  if (tot <= 0) return items[Math.floor(Math.random() * items.length)];
  let r = Math.random() * tot;
  for (let i = 0; i < items.length; i++) { r -= ws[i]; if (r <= 0) return items[i]; }
  return items[items.length - 1];
};
const kwClean = (s: string | null, strike: RegExp) => {
  if (!s) return null;
  const parts = s.split(",").map((x) => x.trim().replace(/\s+/g, "+")).filter((x) => x && !strike.test(x.replace(/\+/g, " "))).slice(0, 5);
  return parts.length ? parts.join(",") : null;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const ua = req.headers.get("user-agent") || "";
  const bot = BOT.test(ua);
  if (req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || typeof b.imp !== "string" || !Array.isArray(b.units) || bot) return json({ ok: true });
    const { data: served } = await sb.from("unit_events").select("page_id,unit_id,ad_id,partner_id,layout,src").eq("imp_id", b.imp).eq("kind", "served");
    const ids = new Set(b.units.map(Number));
    const rows = (served || []).filter((s) => ids.has(Number(s.unit_id))).map((s) => ({ ...s, imp_id: b.imp, kind: "viewed" }));
    if (rows.length) await sb.from("unit_events").upsert(rows, { onConflict: "imp_id,unit_id,kind", ignoreDuplicates: true });
    return json({ ok: true, viewed: rows.length });
  }
  const q = new URL(req.url).searchParams;
  const cfg = await config();
  const page = cfg.pages.get(parseInt(q.get("o") || "0"));
  if (!page || !page.units.length) return json({ error: "No active page" }, 404);
  const src = q.get("src") === "hosted" ? "hosted" : "embed";
  let pid = (q.get("p") || "").toUpperCase();
  if (page.partner_id) pid = page.partner_id;
  if (!cfg.partners.has(pid)) pid = "P000";
  const layouts: string[] = (page.layouts || ["A"]).filter((l: string) => LAYOUTS.includes(l));
  const layout = layouts.length > 1 ? pick(layouts, (l) => page.layout_mode === "auto" && page.layout_shares ? +page.layout_shares[l] : 1) : (layouts[0] || "A");
  const imp = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const strike = cfg.strike;
  const subs = [1, 2, 3, 4, 5].map((n) => [n, q.get("s" + n)]).filter(([, v]) => v);
  const units = page.units.map((u: any) => {
    const ad = pick(u.ads, (a: any) => u.mode === "auto" ? (a.auto_share ?? 1) : a.weight);
    const p = new URLSearchParams();
    for (const [n, v] of subs) p.set("s" + n, String(v).slice(0, 100));
    const kw = kwClean(ad.kw, strike);
    if (kw) p.set("kw", kw);
    p.set("ua", String(ad.id)); p.set("ui", imp); p.set("ul", layout); p.set("us", src);
    const href = GO + ad.offer_id + "/" + pid + "?" + p.toString().replace(/%2B/g, "+").replace(/%2C/g, ",");
    return { unit: u.id, slot: u.slot, ad: ad.id, title: ad.title, subtitle: ad.subtitle, icon: ad.icon, href };
  });
  if (!bot) {
    await sb.from("unit_events").insert(units.map((u: any) => ({ imp_id: imp, page_id: page.id, unit_id: u.unit, ad_id: u.ad, partner_id: pid, layout, src, kind: "served" })));
  }
  return json({ imp, page: page.id, layout, headline: page.headline || "What are you looking for?", thanks: src === "embed" && page.show_thanks, style: page.style || {}, units });
});
