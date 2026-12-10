import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const fill = (u: string, m: Record<string, string>) => u.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(m[k] ?? ""));
const nf = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

Deno.serve(async (req) => {
  const url = new URL(req.url);
  let parts = url.pathname.split("/").filter(Boolean);
  const gi = parts.indexOf("go"); if (gi >= 0) parts = parts.slice(gi + 1);
  const q = url.searchParams;
  const sub = (n: number) => q.get("s" + n) ?? q.get("sub" + n) ?? null;
  const ip = (req.headers.get("x-cx-ip") || req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ctx = { p_s1: sub(1), p_s2: sub(2), p_s3: sub(3), p_s4: sub(4), p_s5: sub(5), p_ip: ip,
    p_country: req.headers.get("x-cx-country") || req.headers.get("cf-ipcountry"), p_ua: req.headers.get("user-agent"), p_ref: req.headers.get("x-cx-referer") || req.headers.get("referer") };
  // Everflow-style: /{offer_id}/{partner_id}  or ?oid=&pid=
  const oid = parts[0] && /^\d{1,9}$/.test(parts[0]) ? parts[0] : q.get("oid");
  const pid = parts[1] ?? q.get("pid");
  let res;
  if (oid && pid && /^[A-Za-z0-9]{1,20}$/.test(pid)) res = await sb.rpc("resolve_offer_click", { p_offer: parseInt(oid), p_partner: pid, ...ctx });
  else if (parts.length === 1 && /^[a-z0-9-]{2,40}$/i.test(parts[0])) res = await sb.rpc("resolve_click", { p_slug: parts[0].toLowerCase(), ...ctx });
  else return nf();
  const data = res.data;
  if (res.error || !data) return nf();
  // Ad unit clicks: tag the click with the unit ad, impression, layout and placement type
  const ua = q.get("ua");
  if (ua && /^\d{1,12}$/.test(ua) && data.click_id) {
    await sb.rpc("tag_unit_click", { p_click: data.click_id, p_ad: parseInt(ua), p_imp: q.get("ui") ?? "", p_layout: q.get("ul") ?? "", p_src: q.get("us") ?? "" });
  }
  let dest: string;
  if (data.type === "offer") {
    const kw = q.get("kw") ?? data.kw;
    const utm = data.partner_id + "_" + (sub(1) ?? "");
    const kwq = kw ? encodeURIComponent(kw).replace(/%2B/g, "+").replace(/%2C/g, ",").replace(/%20/g, "+") : "";
    if (/\{\w+\}/.test(data.base_url)) {
      // Offer URL with placeholders, e.g. https://adv.com/c?sub1={click_id}&sub2={partner_id}
      dest = fill(data.base_url.replace(/\{kw\}/g, "\u0000KW\u0000"), { click_id: data.click_id, partner_id: data.partner_id, s1: sub(1) ?? "", s2: sub(2) ?? "", s3: sub(3) ?? "", s4: sub(4) ?? "", s5: sub(5) ?? "", utm_term: utm }).replace(/\u0000KW\u0000/g, kwq);
    } else {
      const sep = data.base_url.includes("?") ? "&" : "?";
      dest = data.base_url + sep + "click_id=" + data.click_id + (kw ? "&kw=" + kwq : "") + "&utm_term=" + encodeURIComponent(utm);
    }
  } else {
    dest = fill(data.custom_url, { click_id: data.click_id, partner_id: data.partner_id, s1: sub(1) ?? "", s2: sub(2) ?? "", s3: sub(3) ?? "", s4: sub(4) ?? "", s5: sub(5) ?? "" });
  }
  return new Response(null, { status: 302, headers: { location: dest, "cache-control": "no-store" } });
});
