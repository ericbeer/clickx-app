// In-platform messages between partners and the Intent Calls team, also emailed.
// POST {body, topic?, partner_id?}
//  - Partner sends: stored as 'in', emailed to the team (admins + the partner's account manager).
//  - Team sends (admin, or the partner's account manager): stored as 'out', emailed to the partner.
// Email replies go to partners@mail.clickxtech.com and land back in the platform inbox.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const svc = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ADMINS = ["eric@performancemarketer.io", "jimmy.termine@lumenix.me"];
const FROM = "Intent Calls Partners <partners@mail.clickxtech.com>";
const PORTAL = "https://intentcalls.com/partners/";
const TOPICS = ["Question", "New offers", "Get approved", "Payments", "Tracking / links", "Ad units", "Other"];
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function send(to: string[], subject: string, body: string, cta: string, href: string) {
  const { data: k } = await svc.from("app_secrets").select("value").eq("key", "resend_api_key").maybeSingle();
  const key = Deno.env.get("RESEND_API_KEY") || (k?.value as string);
  const html = `<div style="font:15px/1.55 Arial,sans-serif;color:#111;max-width:560px"><div style="white-space:pre-wrap;border-left:3px solid #c2410c;padding:4px 0 4px 14px;margin:0 0 18px">${esc(body)}</div>
    <p><a href="${href}" style="display:inline-block;background:#c2410c;color:#fff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:8px">${esc(cta)}</a></p>
    <p style="font-size:12px;color:#6b7280">You can reply to this email or answer in the portal. Intent Calls, LLC · <a href="https://intentcalls.com/terms.html">Terms</a> · <a href="https://intentcalls.com/privacy.html">Privacy</a></p></div>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html, reply_to: "partners@mail.clickxtech.com" }) });
  return r.ok;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const auth = req.headers.get("authorization") || "";
  const user = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: u } = await user.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  if (!u?.user) return json({ error: "Sign in first" }, 401);
  const me = (u.user.email || "").toLowerCase();
  const b = await req.json().catch(() => ({}));
  const body = String(b.body || "").trim().slice(0, 5000);
  if (body.length < 2) return json({ error: "Write a message first" }, 400);
  const topic = TOPICS.includes(b.topic) ? b.topic : null;

  const { data: mine } = await svc.from("partners").select("id,name,company,email,account_manager").eq("user_id", u.user.id).maybeSingle();
  if (mine) {
    const { data: row, error } = await svc.from("portal_messages").insert({ partner_id: mine.id, direction: "in", topic, body, author_email: me, author_role: "partner" }).select("id").single();
    if (error) return json({ error: error.message }, 500);
    const to = [...new Set([...ADMINS, (mine.account_manager || "").toLowerCase()].filter(Boolean))];
    const ok = await send(to, `${mine.name}${mine.company ? " (" + mine.company + ")" : ""} · ${topic || "Message"}`, body, "Reply in the admin", PORTAL + "#messages");
    await svc.from("portal_messages").update({ email_status: ok ? "sent" : "failed" }).eq("id", row.id);
    await svc.from("activity_log").insert({ actor_email: me, actor_role: "partner", action: "message.partner_sent", target: mine.id, details: { topic, message_id: row.id }, source: "app" });
    return json({ ok: true, id: row.id });
  }

  const [{ data: isAdm }, { data: isMgr }] = await Promise.all([user.rpc("is_admin"), user.rpc("is_manager")]);
  if (!isAdm && !isMgr) return json({ error: "Not allowed" }, 403);
  const { data: p } = await svc.from("partners").select("id,name,email,account_manager").eq("id", String(b.partner_id || "")).maybeSingle();
  if (!p) return json({ error: "No such partner" }, 404);
  if (!isAdm && (p.account_manager || "").toLowerCase() !== me) return json({ error: "Not your partner" }, 403);
  const { data: row, error } = await svc.from("portal_messages").insert({ partner_id: p.id, direction: "out", topic, body, author_email: me, author_role: isAdm ? "admin" : "manager", team_read_at: new Date().toISOString() }).select("id").single();
  if (error) return json({ error: error.message }, 500);
  let ok: boolean | null = null;
  if (p.email && b.email !== false) ok = await send([p.email], `Message from Intent Calls${topic ? " · " + topic : ""}`, body, "Open your partner portal", PORTAL + "#msgs");
  await svc.from("portal_messages").update({ email_status: ok === null ? null : ok ? "sent" : "failed" }).eq("id", row.id);
  await svc.from("activity_log").insert({ actor_email: me, actor_role: isAdm ? "admin" : "manager", action: "message.team_sent", target: p.id, details: { topic, message_id: row.id, emailed: ok }, source: "app" });
  return json({ ok: true, id: row.id, emailed: ok });
});
