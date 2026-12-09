// Partner ad-unit requests: email alerts + one-tap approval from email.
//  - Database trigger (x-hook-secret) on submit  -> email admins what changed + approve link
//  - Database trigger on approve / send back      -> email the partner (no login needed)
//  - approve.html (signed link) -> view / approve / send back without logging in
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
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function secret(key: string) {
  const { data } = await sb.from("app_secrets").select("value").eq("key", key).maybeSingle();
  return data?.value as string | undefined;
}
async function token(id: number) {
  const k = await secret("unit_approve_link_secret");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(k!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("unit-draft:" + id)));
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

/* Load a request with its partner, the live page and offer names, and list what changed */
async function load(id: number) {
  const { data: d } = await sb.from("unit_drafts").select("*").eq("id", id).maybeSingle();
  if (!d) return null;
  const { data: p } = await sb.from("partners").select("id,name,company,email").eq("id", d.partner_id).maybeSingle();
  const { data: offers } = await sb.from("offers").select("id,name");
  const of = (oid: number) => (offers || []).find((o: any) => o.id === oid)?.name || "offer " + oid;
  let live: any = null;
  const pageId = d.applied_page || d.page_id;
  if (d.page_id) {
    const { data: pg } = await sb.from("ad_pages").select("*").eq("id", d.page_id).maybeSingle();
    const { data: us } = await sb.from("ad_units").select("*").eq("page_id", d.page_id);
    const { data: ads } = await sb.from("unit_ads").select("*").in("unit_id", (us || []).map((u: any) => u.id)).neq("status", "archived");
    if (pg) live = { ...pg, units: (us || []).map((u: any) => ({ ...u, ads: (ads || []).filter((a: any) => a.unit_id === u.id) })) };
  }
  const b = d.payload, out: string[] = [];
  if (!live || d.status === "approved") {
    if (!d.page_id) out.push(`New page "${b.name}" with ${b.units.length} units and ${b.units.reduce((t: number, u: any) => t + u.ads.length, 0)} ads`);
  }
  if (live && d.status === "submitted") {
    if ((live.headline || "") !== (b.headline || "")) out.push(`Message on top: "${live.headline || "—"}" → "${b.headline || "—"}"`);
    if (live.name !== b.name) out.push(`Name → ${b.name}`);
    if ([...(live.layouts || [])].sort().join() !== [...b.layouts].sort().join()) out.push(`Layouts ${(live.layouts || []).join(", ")} → ${b.layouts.join(", ")}`);
    if (live.layout_mode !== b.layout_mode) out.push(`Layout rotation → ${b.layout_mode === "auto" ? "auto-optimize" : "even split"}`);
    if (!!live.show_thanks !== !!b.show_thanks) out.push(`"You're all set" header → ${b.show_thanks ? "on" : "off"}`);
    for (const u of b.units) {
      const o = live.units.find((x: any) => x.slot === u.slot);
      if (!o) { out.push(`Unit ${u.slot} added (${u.ads.length} ads)`); continue; }
      if (o.mode !== u.mode) out.push(`Unit ${u.slot} rotation → ${u.mode}`);
      for (const x of u.ads) {
        const y = x.id && o.ads.find((z: any) => z.id === x.id);
        if (!y) { out.push(`Unit ${u.slot}: new ad "${x.title}" → ${of(x.offer_id)}`); continue; }
        const ch: string[] = [];
        if (y.title !== x.title) ch.push(`title "${x.title}"`);
        if ((y.subtitle || "") !== (x.subtitle || "")) ch.push(`subtitle "${x.subtitle || ""}"`);
        if (y.offer_id !== x.offer_id) ch.push(`offer ${of(x.offer_id)}`);
        if (y.icon !== x.icon) ch.push(`icon ${x.icon}`);
        if ((y.kw || "") !== (x.kw || "")) ch.push(`keywords ${x.kw || "default"}`);
        if (u.mode === "manual" && +y.weight !== +x.weight) ch.push(`${x.weight}%`);
        if ((y.status === "paused") !== (x.status === "paused")) ch.push(x.status === "paused" ? "turned off" : "turned on");
        if (ch.length) out.push(`Unit ${u.slot} "${y.title}": ${ch.join(", ")}`);
      }
      for (const y of o.ads.filter((y: any) => !u.ads.some((x: any) => x.id === y.id))) out.push(`Unit ${u.slot}: remove "${y.title}"`);
    }
    for (const o of live.units.filter((o: any) => !b.units.some((u: any) => u.slot === o.slot) && o.ads.length)) out.push(`Remove Unit ${o.slot}`);
  }
  return { d, p, live, pageId, changes: out.length ? out : ["No visible changes"], offerName: of };
}

const shell = (title: string, inner: string) => `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#121212;max-width:560px">
<div style="background:#e3120b;color:#fff;display:inline-block;font-weight:700;font-size:13px;padding:4px 10px">Intent Calls Partners</div>
<h2 style="font:700 22px/1.25 Georgia,serif;margin:16px 0 8px">${title}</h2>${inner}
<p style="color:#777;font-size:12px;margin-top:28px">Intent Calls, LLC · 1 Blue Hill Plaza, Pearl River, NY 10965</p></div>`;
const btn = (href: string, label: string, color = "#121212") => `<a href="${href}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;margin:6px 8px 6px 0">${label}</a>`;

async function alertAdmins(id: number) {
  const x = await load(id);
  if (!x || x.d.status !== "submitted") return "skip";
  const who = x.p ? `${x.p.name} (${x.p.id})` : x.d.partner_id;
  const page = x.d.page_id ? `#${x.d.page_id} · ${x.live?.name || ""}` : "New page";
  const link = `${PORTAL}approve.html?d=${id}&t=${await token(id)}`;
  await send(ADMINS, `Approve? ${x.p?.name || x.d.partner_id} changed ad units (${page})`, shell(`${esc(who)} wants to change ad units`,
    `<p style="margin:0 0 10px"><b>Page:</b> ${esc(page)}</p><ul style="padding-left:18px;margin:0 0 14px">${x.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
    ${btn(link, "See preview &amp; approve", "#127a3c")}<p style="font-size:13px;color:#555">Nothing changes on the live page until it's approved. The link shows all 6 layouts, then one tap approves or sends it back.</p>`));
  await sb.from("unit_drafts").update({ alerted_at: new Date().toISOString() }).eq("id", id);
  return "sent admins";
}

async function alertPartner(id: number) {
  const x = await load(id);
  if (!x || !x.p?.email || !["approved", "rejected"].includes(x.d.status)) return "skip";
  const name = (x.p.name || "").split(" ")[0] || "there";
  const pg = x.d.applied_page || x.d.page_id;
  if (x.d.status === "approved") {
    const hosted = `https://everydayinterests.com/?o=${pg}&p=${encodeURIComponent(x.p.id)}`;
    await send([x.p.email], `Your ad unit changes are live (page #${pg})`, shell(`You're all set, ${esc(name)}. Your changes are live.`,
      `<p>We approved your ad unit changes for <b>${esc(x.d.payload.name)}</b> (page #${pg}). They're showing now. <b>You don't need to log in or change anything.</b></p>
      ${x.d.admin_note ? `<p style="border-left:4px solid #2e6f8e;background:#eef3f6;padding:10px 12px">Note from Intent Calls: ${esc(x.d.admin_note)}</p>` : ""}
      <p style="font-size:14px">Your existing embed code (Option 1) and hosted link (Option 2) already show the new version.<br>Hosted link: <a href="${hosted}">${hosted.replace("https://", "")}</a></p>
      <p style="font-size:13px;color:#555">Questions? Just reply to this email.</p>`));
  } else {
    await send([x.p.email], `Your ad unit changes need a quick fix (page ${pg ? "#" + pg : "new page"})`, shell(`One quick change, ${esc(name)}`,
      `<p>We looked at your ad unit changes for <b>${esc(x.d.payload.name)}</b> and need one thing adjusted before they go live. Your live page is unchanged.</p>
      ${x.d.admin_note ? `<p style="border-left:4px solid #e3120b;background:#fdf0ef;padding:10px 12px"><b>What to change:</b> ${esc(x.d.admin_note)}</p>` : ""}
      ${btn(PORTAL + "#myunits", "Fix it in the partner portal")}<p style="font-size:13px;color:#555">Or just reply to this email and we'll help.</p>`));
  }
  return "sent partner";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ ok: true });
  const body = await req.json().catch(() => ({}));
  try {
    // 1) database trigger
    const hook = req.headers.get("x-hook-secret");
    if (hook) {
      if (hook !== (await secret("unit_alert_hook_secret"))) return json({ error: "bad secret" }, 401);
      if (body.ping) return json({ ok: true, resend: !!(Deno.env.get("RESEND_API_KEY") || (await secret("resend_api_key"))) });
      const id = +body.draft_id;
      const r = body.event === "submitted" ? await alertAdmins(id) : await alertPartner(id);
      return json({ ok: true, r });
    }
    // 2) signed approve link (approve.html)
    const id = +body.d;
    if (!id || !body.t || body.t !== (await token(id))) return json({ error: "This link isn't valid." }, 403);
    if (body.action === "view") {
      const x = await load(id);
      if (!x) return json({ error: "Request not found." }, 404);
      return json({ status: x.d.status, partner: x.p ? { id: x.p.id, name: x.p.name } : { id: x.d.partner_id }, page_id: x.d.page_id, page_name: x.live?.name || null,
        submitted_at: x.d.submitted_at, reviewed_at: x.d.reviewed_at, admin_note: x.d.admin_note, payload: x.d.payload, changes: x.changes });
    }
    if (body.action === "approve" || body.action === "reject") {
      const { data, error } = await sb.rpc("_unit_review", { p_draft: id, p_approve: body.action === "approve", p_note: body.note ? String(body.note).slice(0, 500) : null, p_reviewer: null, p_via: "email" });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, page_id: data });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
