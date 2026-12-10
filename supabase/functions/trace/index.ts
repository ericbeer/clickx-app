// Admin tool: follow an offer's destination through every redirect and report each hop and the final landing URL.
// POST {offer_id} or {url}. Admins only. Uses a test click_id ("trace-test") so no partner is credited.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const svc = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function startUrl(o: any) {
  const kw = (o.default_kw || "").trim();
  const kwq = kw ? encodeURIComponent(kw).replace(/%2B/g, "+").replace(/%2C/g, ",").replace(/%20/g, "+") : "";
  if (/\{\w+\}/.test(o.base_url)) {
    const m: Record<string, string> = { click_id: "trace-test", partner_id: "P000", utm_term: "P000_trace", kw: kwq };
    return o.base_url.replace(/\{(\w+)\}/g, (_: string, k: string) => k === "kw" ? kwq : encodeURIComponent(m[k] ?? ""));
  }
  const sep = o.base_url.includes("?") ? "&" : "?";
  return o.base_url + sep + "click_id=trace-test" + (kw ? "&kw=" + kwq : "") + "&utm_term=P000_trace";
}
async function follow(start: string) {
  const hops: { url: string; status: number; via: string }[] = [];
  let url = start, via = "start";
  for (let i = 0; i < 12; i++) {
    let r: Response;
    try { r = await fetch(url, { redirect: "manual", headers: { "user-agent": UA, accept: "text/html,*/*" }, signal: AbortSignal.timeout(8000) }); }
    catch (e) { hops.push({ url, status: 0, via: "error: " + (e as Error).message }); break; }
    hops.push({ url, status: r.status, via });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) { url = new URL(loc, url).toString(); via = "redirect " + r.status; await r.body?.cancel(); continue; }
    if (r.status === 200 && (r.headers.get("content-type") || "").includes("html")) {
      const html = (await r.text()).slice(0, 200000);
      const m = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>]+)/i)
        || html.match(/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i) || html.match(/location\.replace\(\s*["']([^"']+)["']/i);
      if (m && m[1] && !m[1].startsWith("#")) { url = new URL(m[1].replace(/&amp;/g, "&"), url).toString(); via = "page refresh / script"; continue; }
    } else await r.body?.cancel();
    break;
  }
  return { hops, final: hops[hops.length - 1]?.url };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const user = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("authorization") || "" } }, auth: { persistSession: false } });
  const { data: adm } = await user.rpc("is_admin");
  if (adm !== true) return json({ error: "Admins only" }, 403);
  const b = await req.json().catch(() => ({}));
  const out: any[] = [];
  if (b.offer_id) {
    const oid = parseInt(b.offer_id);
    const { data: o } = await svc.from("offers").select("id,name,base_url,default_kw").eq("id", oid).maybeSingle();
    if (!o) return json({ error: "No such offer" }, 404);
    const { data: ds } = await svc.from("offer_destinations").select("position,target_offer_id,custom_url,kw,weight").eq("offer_id", oid).order("position");
    const rows = (ds || []).filter((d: any) => d.target_offer_id || d.custom_url);
    if (!rows.length) rows.push({ position: 1, target_offer_id: oid, weight: 100 });
    for (const d of rows) {
      let start: string, label: string;
      if (d.custom_url) { start = d.custom_url.replace(/\{(\w+)\}/g, (_: string, k: string) => k === "partner_id" ? "P000" : "trace-test"); label = "Custom URL"; }
      else { const { data: t } = await svc.from("offers").select("id,name,base_url,default_kw").eq("id", d.target_offer_id).maybeSingle(); if (!t?.base_url) continue;
        start = startUrl({ ...t, default_kw: d.kw || t.default_kw }); label = t.id + " · " + t.name; }
      out.push({ position: d.position, weight: d.weight, label, ...(await follow(start)) });
    }
  } else if (typeof b.url === "string" && /^https?:\/\//.test(b.url)) out.push({ label: "URL", ...(await follow(b.url)) });
  else return json({ error: "Send offer_id or url" }, 400);
  return json({ traces: out, at: new Date().toISOString() });
});
