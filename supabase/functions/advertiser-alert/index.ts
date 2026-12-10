// New advertiser sign-up (intentcalls.com/advertisers/) -> email the admins with everything they told us.
// Called by the advertiser_app_alert trigger: GET ?id=<application id>&t=<settings.cron_token>
// Deploy with verify_jwt = false (pg_net calls it without a user token; the cron token guards it).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ADMINS = ["eric@performancemarketer.io", "jimmy.termine@lumenix.me"];
const FROM = "Intent Calls Partners <partners@mail.clickxtech.com>";
const PAGE = "https://intentcalls.com/partners/#adv";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const NAMES: Record<string, string> = { CPL: "Per lead", CPA: "Per sale", CPCall: "Per call", CPC: "Per click", RevShare: "Revenue share", CPM: "Per 1,000 views" };

Deno.serve(async (req) => {
  const u = new URL(req.url), t = u.searchParams.get("t"), id = +(u.searchParams.get("id") || 0);
  const { data: tok } = await sb.from("settings").select("value").eq("key", "cron_token").maybeSingle();
  const want = Array.isArray(tok?.value) ? tok?.value[0] : tok?.value;
  if (!t || !want || t !== want || !id) return new Response("forbidden", { status: 403 });
  const { data: a } = await sb.from("advertiser_applications").select("*").eq("id", id).maybeSingle();
  if (!a) return Response.json({ error: "not found" }, { status: 404 });
  const d = (a.details || {}) as Record<string, any>;
  const rates = (a.pay_models || []).map((k: string) => `<b>${esc(NAMES[k] || k)}</b>: ${esc(d.rates?.[k]?.rate || "rate not given")}${d.rates?.[k]?.rule ? ` <span style="color:#6b7280">(${esc(d.rates[k].rule)})</span>` : ""}`).join("<br>");
  const row = (k: string, v: unknown) => v && String(v).trim() ? `<tr style="border-top:1px solid #e5e7eb"><td style="color:#6b7280;white-space:nowrap;vertical-align:top">${esc(k)}</td><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>` : "";
  const addr = [a.address1, a.address2, [a.city, a.state].filter(Boolean).join(", ") + (a.zip ? " " + a.zip : ""), a.country].filter((x) => x && String(x).trim()).join(", ");
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 4px">New advertiser: ${esc(a.company)}</h2>
    <p style="margin:0 0 14px;color:#374151">${esc(a.contact_name)}${a.title ? ", " + esc(a.title) : ""} · <a href="mailto:${esc(a.email)}">${esc(a.email)}</a>${a.phone ? " · " + esc(a.phone) : ""}</p>
    <div style="background:#fff7ed;border-left:4px solid #ff5a1f;padding:12px 14px;margin:0 0 14px"><div style="font-size:13px;color:#9a3412;font-weight:bold;margin-bottom:4px">HOW THEY'LL PAY</div>${rates}</div>
    <table cellpadding="6" style="border-collapse:collapse;font-size:14px;width:100%">
      ${row("Budget", d.monthly_budget)}${row("Caps", d.caps)}${row("Payable event", d.payable_definition)}
      ${row("Industry", a.vertical)}${row("Product", d.product)}${row("Website", a.website)}${row("What they do", a.description)}
      ${row("Ideal customer", d.ideal_customer)}${row("Geos", d.geos)}${row("Hours", d.hours)}${row("Customer value", d.customer_value)}
      ${row("Buys from today", d.current_sources)}${row("Traffic allowed", (d.traffic_allowed || []).join(", ") || "Any")}${row("Restrictions", d.restrictions)}
      ${row("Tracking", [d.tracking, d.tracking_platform].filter(Boolean).join(" · "))}${row("Lead delivery", d.delivery)}${row("Offer link", d.offer_url)}
      ${row("Address", addr)}${row("Billing", [d.billing_email, d.billing_phone].filter(Boolean).join(" · "))}${row("Terms wanted", d.payment_terms)}
      ${row("Start", d.start)}${row("Heard from", d.heard_from)}${row("Notes", d.notes)}
    </table>
    <p style="margin:18px 0"><a href="${PAGE}" style="display:inline-block;background:#c2410c;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px">Review &amp; approve</a></p>
    <p style="font-size:12px;color:#6b7280">Reply to this email to answer ${esc(a.contact_name)} directly.</p></div>`;
  const { data: k } = await sb.from("app_secrets").select("value").eq("key", "resend_api_key").maybeSingle();
  const key = Deno.env.get("RESEND_API_KEY") || (k?.value as string);
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: ADMINS, reply_to: a.email, subject: `New advertiser sign-up: ${a.company} (${(a.pay_models || []).map((x: string) => NAMES[x] || x).join(", ")})`, html }) });
  return Response.json({ emailed: r.ok });
});
