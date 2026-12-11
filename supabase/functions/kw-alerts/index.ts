// Keyword offer emails + one-tap approval from email.
//  - Database trigger (x-hook-secret):
//      pending  -> email admins the keyword, the partner and a one-tap approve link
//      instant  -> FYI to admins (a partner made a live keyword offer)
//      approved / rejected -> email the partner (approved includes their tracking link)
//  - kw-approve.html (signed link) -> view / approve / send back without logging in
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, x-hook-secret",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const ADMINS = ["eric@performancemarketer.io", "jimmy.termine@lumenix.me"];
const FROM = "Intent Calls Partners <partners@mail.clickxtech.com>";
const PORTAL = "https://intentcalls.com/partners/";
const SHORT = "https://go.clickxtech.com/";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function secret(key: string) {
  const { data } = await sb.from("app_secrets").select("value").eq("key", key).maybeSingle();
  return data?.value as string | undefined;
}
async function token(id: number) {
  const k = await secret("kw_approve_link_secret");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(k!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("kw-request:" + id)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
async function send(to: string[], subject: string, html: string) {
  const key = Deno.env.get("RESEND_API_KEY") || (await secret("resend_api_key"));
  if (!key) throw new Error("No RESEND_API_KEY");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html, reply_to: "partners@mail.clickxtech.com" }),
  });
  if (!r.ok) throw new Error("Resend " + r.status + " " + (await r.text()));
}

async function load(id: number) {
  const { data: r } = await sb.from("keyword_requests").select("*").eq("id", id).maybeSingle();
  if (!r) return null;
  const [{ data: p }, { data: par }, { data: off }, { data: parents }] = await Promise.all([
    sb.from("partners").select("id,name,company,email").eq("id", r.partner_id).maybeSingle(),
    sb.from("offers").select("id,name,payout,geos").eq("id", r.parent_offer_id).maybeSingle(),
    r.offer_id ? sb.from("offers").select("id,name").eq("id", r.offer_id).maybeSingle() : Promise.resolve({ data: null }),
    sb.from("offers").select("id,name").eq("status", "active").is("parent_offer_id", null).is("owner_partner_id", null).order("id"),
  ]);
  return { r, p, par, off, parents: parents || [] };
}

const shell = (title: string, inner: string) => `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#121212;max-width:560px">
<div style="background:#e3120b;color:#fff;display:inline-block;font-weight:700;font-size:13px;padding:4px 10px">Intent Calls Partners</div>
<h2 style="font:700 22px/1.25 Georgia,serif;margin:16px 0 8px">${title}</h2>${inner}
<p style="color:#777;font-size:12px;margin-top:28px">Intent Calls, LLC · 1 Blue Hill Plaza, Pearl River, NY 10965</p></div>`;
const btn = (href: string, label: string, color = "#121212") => `<a href="${href}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;margin:6px 8px 6px 0">${label}</a>`;
const big = (kw: string) => `<p style="font:700 26px/1.2 Georgia,serif;margin:6px 0 12px">“${esc(kw)}”</p>`;

async function alertAdmins(id: number, instant: boolean) {
  const x = await load(id);
  if (!x) return "skip";
  const who = x.p ? `${x.p.name} (${x.p.id})` : x.r.partner_id;
  if (instant) {
    await send(ADMINS, `FYI: ${x.p?.name || x.r.partner_id} made keyword offer ${x.r.offer_id} “${x.r.keyword}”`, shell(`${esc(who)} made a keyword offer`,
      `${big(x.r.keyword)}<p style="margin:0 0 10px">Runs on <b>${esc(x.par?.id)} · ${esc(x.par?.name)}</b> as offer <b>${esc(x.r.offer_id)}</b>. It's live now for this partner only.</p>
      ${btn(PORTAL + "#links", "See it in Offers &amp; links")}<p style="font-size:13px;color:#555">This partner is set to instant keyword offers. To pause it, open the offer and set Status to paused.</p>`));
  } else {
    if (x.r.status !== "pending") return "skip";
    const link = `${PORTAL}kw-approve.html?r=${id}&t=${await token(id)}`;
    await send(ADMINS, `Approve? ${x.p?.name || x.r.partner_id} wants keyword “${x.r.keyword}”`, shell(`${esc(who)} wants a keyword offer`,
      `${big(x.r.keyword)}<p style="margin:0 0 14px">On <b>${esc(x.par?.id)} · ${esc(x.par?.name)}</b>${x.par?.payout ? ` · ${esc(x.par.payout)}` : ""}</p>
      ${btn(link, "Approve or send back", "#127a3c")}<p style="font-size:13px;color:#555">Approving creates the offer and the partner's tracking link right away, and emails them the link.</p>`));
  }
  await sb.from("keyword_requests").update({ alerted_at: new Date().toISOString() }).eq("id", id);
  return "sent admins";
}

async function alertPartner(id: number) {
  const x = await load(id);
  if (!x || !x.p?.email || !["approved", "rejected"].includes(x.r.status) || x.r.instant) return "skip";
  const name = (x.p.name || "").split(" ")[0] || "there";
  if (x.r.status === "approved") {
    const link = `${SHORT}${x.r.offer_id}/${x.p.id}?s1={placement}&s2={campaign}&s3={ad}`;
    await send([x.p.email], `Your keyword offer is live: “${x.r.keyword}”`, shell(`You're approved, ${esc(name)}. Your link is ready.`,
      `${big(x.r.keyword)}<p>Offer <b>${esc(x.r.offer_id)} · ${esc(x.off?.name || x.r.keyword)}</b> is live. Send traffic to this link:</p>
      <p style="font:600 15px/1.4 Menlo,Consolas,monospace;background:#f3f5f6;border:1px solid #d3dbdf;padding:12px;word-break:break-all">${esc(link)}</p>
      <p style="font-size:14px">Replace {placement}, {campaign} and {ad} with your own tracking values (s1–s5), or delete them.</p>
      ${x.r.admin_note ? `<p style="border-left:4px solid #2e6f8e;background:#eef3f6;padding:10px 12px">Note from Intent Calls: ${esc(x.r.admin_note)}</p>` : ""}
      ${btn(PORTAL + "#mylinks", "See all your links")}`));
  } else {
    await send([x.p.email], `Keyword offer not approved: “${x.r.keyword}”`, shell(`We couldn't approve this one, ${esc(name)}`,
      `${big(x.r.keyword)}<p>We can't run this keyword on ${esc(x.par?.name || "that offer")} right now.</p>
      ${x.r.admin_note ? `<p style="border-left:4px solid #e3120b;background:#fdf0ef;padding:10px 12px"><b>Why:</b> ${esc(x.r.admin_note)}</p>` : ""}
      ${btn(PORTAL + "#mylinks", "Try another keyword")}<p style="font-size:13px;color:#555">Questions? Just reply to this email.</p>`));
  }
  return "sent partner";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ ok: true });
  const body = await req.json().catch(() => ({}));
  try {
    const hook = req.headers.get("x-hook-secret");
    if (hook) {
      if (hook !== (await secret("kw_alert_hook_secret"))) return json({ error: "bad secret" }, 401);
      const id = +body.request_id;
      const r = body.event === "pending" ? await alertAdmins(id, false) : body.event === "instant" ? await alertAdmins(id, true) : await alertPartner(id);
      return json({ ok: true, r });
    }
    const id = +body.r;
    if (!id || !body.t || body.t !== (await token(id))) return json({ error: "This link isn't valid." }, 403);
    if (body.action === "view") {
      const x = await load(id);
      if (!x) return json({ error: "Request not found." }, 404);
      return json({ status: x.r.status, keyword: x.r.keyword, partner: x.p ? { id: x.p.id, name: x.p.name, company: x.p.company } : { id: x.r.partner_id },
        parent: x.par, parents: x.parents, offer_id: x.r.offer_id, admin_note: x.r.admin_note, created_at: x.r.created_at });
    }
    if (body.action === "approve" || body.action === "reject") {
      const parent = body.parent ? +body.parent : null;
      const { data, error } = await sb.rpc("_kw_review", { p_req: id, p_approve: body.action === "approve", p_parent: parent, p_note: body.note ? String(body.note).slice(0, 500) : null, p_reviewer: null, p_via: "email" });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, ...data });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
