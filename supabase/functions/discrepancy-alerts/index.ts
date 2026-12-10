// Daily discrepancy check: our revenue vs each advertiser's own report.
// Called by cron (t = settings.cron_token). Emails admins only about NEW gaps:
//   OVER  = we show more revenue than the advertiser (urgent: partners could be overpaid)
//   UNDER = advertiser shows more than we do (we're under-crediting partners)
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ADMINS = ["eric@performancemarketer.io", "jimmy.termine@lumenix.me"];
const FROM = "Intent Calls Partners <partners@mail.clickxtech.com>";
const PAGE = "https://intentcalls.com/partners/#recon";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const m$ = (v: unknown) => "$" + (+(v ?? 0)).toFixed(2);

Deno.serve(async (req) => {
  const t = new URL(req.url).searchParams.get("t");
  const { data: tok } = await sb.from("settings").select("value").eq("key", "cron_token").maybeSingle();
  const want = Array.isArray(tok?.value) ? tok?.value[0] : tok?.value;
  if (!t || !want || t !== want) return new Response("forbidden", { status: 403 });
  const { data, error } = await sb.rpc("take_discrepancy_alerts");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const rows = (data || []) as any[];
  if (!rows.length) return Response.json({ new: 0 });
  const over = rows.filter((r) => r.status === "over"), under = rows.filter((r) => r.status === "under");
  const table = (list: any[], color: string) => `<table cellpadding="6" style="border-collapse:collapse;font:14px Arial;margin:6px 0 16px"><tr style="background:#f3f4f6"><th align="left">Day</th><th align="left">Advertiser · offer</th><th align="right">Their revenue</th><th align="right">Ours</th><th align="right">Gap</th></tr>${list.map((r) => `<tr style="border-top:1px solid #e5e7eb"><td>${esc(r.day)}</td><td>${esc(r.advertiser_name)} · ${r.offer_id} ${esc(r.offer_name)}</td><td align="right">${m$(r.their_rev)}</td><td align="right">${m$(r.our_rev)}</td><td align="right" style="color:${color};font-weight:bold">${m$(Math.abs(+r.diff))}</td></tr>`).join("")}</table>`;
  const html = `<div style="font:15px Arial;color:#111">
    ${over.length ? `<h2 style="color:#b91c1c;margin:0 0 4px">🚨 ${over.length} day(s) where WE show MORE revenue than the advertiser</h2><p style="margin:0">Partners could be paid on revenue the advertiser won't pay. Check before payouts.</p>${table(over, "#b91c1c")}` : ""}
    ${under.length ? `<h3 style="color:#b45309;margin:0 0 4px">${under.length} day(s) where the advertiser shows more than we do</h3><p style="margin:0">Partners are being under-credited. Not urgent, but worth fixing.</p>${table(under, "#b45309")}` : ""}
    <p><a href="${PAGE}">Open the discrepancy check</a></p></div>`;
  const subject = over.length ? `🚨 Revenue discrepancy: we show more than the advertiser (${over.length})` : `Revenue discrepancy: advertiser shows more than us (${under.length})`;
  const { data: k } = await sb.from("app_secrets").select("value").eq("key", "resend_api_key").maybeSingle();
  const key = Deno.env.get("RESEND_API_KEY") || (k?.value as string);
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: ADMINS, subject, html, reply_to: "partners@mail.clickxtech.com" }) });
  return Response.json({ new: rows.length, emailed: r.ok });
});
