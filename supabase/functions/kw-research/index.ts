// Keyword research via DataForSEO (Google Ads data): search volume + top-of-page bid range for keyword ideas.
// POST {category, seeds:[...up to 20], location_code?:2840 (US)} -> saves ideas to keyword_research. Admins only.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const svc = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const auth = req.headers.get("authorization") || "";
  const user = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: u } = await user.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  const { data: adm } = await user.rpc("is_admin");
  if (adm !== true) return json({ error: "Admins only" }, 403);
  const me = (u?.user?.email || "").toLowerCase();

  const { data: sec } = await svc.from("app_secrets").select("key,value").in("key", ["dataforseo_login", "dataforseo_password"]);
  const S = Object.fromEntries((sec || []).map((r: any) => [r.key, r.value]));
  if (!S.dataforseo_login || !S.dataforseo_password) return json({ error: "Connect DataForSEO first (Keyword research › Connect)." }, 400);

  const b = await req.json().catch(() => ({}));
  const category = String(b.category || "General").trim().slice(0, 40) || "General";
  const seeds = (Array.isArray(b.seeds) ? b.seeds : String(b.seeds || "").split(/[,\n]/)).map((x: string) => String(x).trim().toLowerCase().replace(/\+/g, " ")).filter((x: string) => x && x.length <= 80).slice(0, 20);
  if (!seeds.length) return json({ error: "Type at least one seed keyword." }, 400);
  const loc = Number(b.location_code) || 2840;

  const r = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/keywords_for_keywords/live", {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(S.dataforseo_login + ":" + S.dataforseo_password), "content-type": "application/json" },
    body: JSON.stringify([{ keywords: seeds, location_code: loc, language_code: "en", sort_by: "search_volume", include_adult_keywords: false }]),
  });
  const j: any = await r.json().catch(() => ({}));
  const task = j?.tasks?.[0];
  if (!r.ok || !task || task.status_code !== 20000) return json({ error: "DataForSEO: " + (task?.status_message || j?.status_message || r.status) }, 502);
  const items = (task.result || []).filter((x: any) => x?.keyword);
  const rows = items.map((x: any) => ({
    category, keyword: String(x.keyword).toLowerCase().slice(0, 119), volume: x.search_volume ?? null,
    low_bid: x.low_top_of_page_bid ?? null, high_bid: x.high_top_of_page_bid ?? null, cpc: x.cpc ?? null,
    competition: x.competition ?? null, source: "dataforseo", added_by: me,
  }));
  // keep status/offer on keywords we already have; only refresh the numbers
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await svc.from("keyword_research").upsert(rows.slice(i, i + 500), { onConflict: "category,keyword", ignoreDuplicates: false });
    if (error) return json({ error: error.message }, 500);
  }
  await svc.from("activity_log").insert({ actor_email: me, actor_role: "admin", action: "research.search", target: category, details: { seeds, found: rows.length, cost: j.cost ?? task.cost ?? null }, source: "app" });
  return json({ ok: true, found: rows.length, cost: j.cost ?? task.cost ?? null });
});
