// Send an email from the admin after the sender has seen and (optionally) edited it.
// POST {kind:"invite"|"email"|"team_invite", partner_id?, email?, subject, body, preview?}
//  - "email" is any partner email (picked from Saved messages); {link} is optional there
//  - preview:true  -> returns the default subject/body for that person (nothing sent)
//  - otherwise     -> makes a one-time sign-in link, puts it where {link} is, sends via Resend,
//                     and logs who sent what in sent_emails (also activity_log).
// Admins can email anyone; account managers only their own partners.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const svc = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const FROM = "Intent Calls Partners <partners@mail.clickxtech.com>";
const PORTAL = "https://intentcalls.com/partners/";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const DEFAULTS: Record<string, (name: string) => { subject: string; body: string }> = {
  invite: (name) => ({
    subject: "Your Intent Calls partner portal is ready",
    body: `Hi ${name || "there"},\n\nYou're set up in the Intent Calls Partner Network. Tap the button below to sign in. No password needed.\n\n{link}\n\nInside you'll find your tracking links, creatives, ad units and earnings. The first time you sign in you'll accept the partner agreement.\n\nHow it works: https://intentcalls.com/partners/guide.html\n\nQuestions? Just reply to this email.\n\nThe Intent Calls team`,
  }),
  team_invite: (name) => ({
    subject: "You've been added to the Intent Calls partner admin",
    body: `Hi ${name || "there"},\n\nYou've been added to the Intent Calls Partner Network team. Tap the button below to sign in. No password needed.\n\n{link}\n\nQuestions? Just reply to this email.\n\nThe Intent Calls team`,
  }),
};

DEFAULTS.email = (name) => ({ subject: "A note from Intent Calls", body: `Hi ${name || "there"},\n\n\n\nThe Intent Calls team` });

function toHtml(body: string, link: string) {
  const parts = body.split(/\n{2,}/).map((p) => {
    if (p.trim() === "{link}") return `<p style="margin:22px 0"><a href="${esc(link)}" style="display:inline-block;background:#c2410c;color:#fff;text-decoration:none;font-weight:bold;padding:13px 24px;border-radius:8px">Sign in to your portal</a></p>`;
    return `<p style="margin:0 0 14px">${esc(p).replace(/\{link\}/g, `<a href="${esc(link)}">sign-in link</a>`).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}">${u.replace(/^https?:\/\//, "")}</a>`).replace(/\n/g, "<br>")}</p>`;
  }).join("");
  return `<div style="font:15px/1.55 Arial,sans-serif;color:#111;max-width:560px">${parts}
  <p style="font-size:12px;color:#6b7280;margin-top:26px">${link ? `This sign-in link works once. If it has expired, go to <a href="${PORTAL}">intentcalls.com/partners</a> and type your email to get a new code.<br>` : `You can reply to this email or answer in your <a href="${PORTAL}">partner portal</a>.<br>`}Intent Calls, LLC · <a href="https://intentcalls.com/partners/agreement.html">Partner agreement</a> · <a href="https://intentcalls.com/terms.html">Terms</a> · <a href="https://intentcalls.com/privacy.html">Privacy</a></p></div>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const auth = req.headers.get("authorization") || "";
  const user = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: u } = await user.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  const me = (u?.user?.email || "").toLowerCase();
  const [{ data: isAdm }, { data: isMgr }] = await Promise.all([user.rpc("is_admin"), user.rpc("is_manager")]);
  if (!me || (!isAdm && !isMgr)) return json({ error: "Not allowed" }, 403);
  const b = await req.json().catch(() => ({}));
  const kind = b.kind === "team_invite" ? "team_invite" : b.kind === "email" ? "email" : "invite";
  if (kind === "team_invite" && !isAdm) return json({ error: "Admins only" }, 403);

  let to = "", name = "", pid: string | null = null;
  if (kind !== "team_invite") {
    const { data: p } = await svc.from("partners").select("id,name,email,account_manager").eq("id", String(b.partner_id || "")).maybeSingle();
    if (!p) return json({ error: "No such partner" }, 404);
    if (!isAdm && (p.account_manager || "").toLowerCase() !== me) return json({ error: "Not your partner" }, 403);
    if (!p.email) return json({ error: "This partner has no login email" }, 400);
    to = p.email.toLowerCase(); name = (p.name || "").split(" ")[0]; pid = p.id;
  } else {
    const { data: t } = await svc.from("team").select("email,name").ilike("email", String(b.email || "")).maybeSingle();
    if (!t) return json({ error: "Not on the team" }, 404);
    to = t.email.toLowerCase(); name = (t.name || "").split(" ")[0];
  }
  const def = DEFAULTS[kind](name);
  if (b.preview) return json({ to, ...def });

  const subject = String(b.subject || def.subject).slice(0, 200);
  const body = String(b.body || def.body).slice(0, 8000);
  if (kind !== "email" && !body.includes("{link}")) return json({ error: "Keep {link} in the message: that's where the sign-in button goes." }, 400);
  if (/\[[A-Z][A-Z0-9 /_-]*\]/.test(subject + " " + body)) return json({ error: "Fill in the [BRACKETED] parts first: " + ((subject + " " + body).match(/\[[A-Z][A-Z0-9 /_-]*\]/g) || []).slice(0, 4).join(", ") }, 400);

  // One-time sign-in link (creates the account on first invite), only when the message has {link}
  let link = "";
  if (body.includes("{link}")) {
    let g = await svc.auth.admin.generateLink({ type: "magiclink", email: to, options: { redirectTo: PORTAL } });
    if (g.error) g = await svc.auth.admin.generateLink({ type: "invite", email: to, options: { redirectTo: PORTAL } });
    if (g.error || !g.data?.properties?.action_link) return json({ error: "Couldn't make a sign-in link: " + (g.error?.message || "unknown") }, 500);
    link = g.data.properties.action_link;
  }

  const html = toHtml(body, link);
  const { data: k } = await svc.from("app_secrets").select("value").eq("key", "resend_api_key").maybeSingle();
  const key = Deno.env.get("RESEND_API_KEY") || (k?.value as string);
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, reply_to: "partners@mail.clickxtech.com" }) });
  const rj: any = await r.json().catch(() => ({}));
  const stored = link ? html.split(esc(link)).join(PORTAL + "#signin-link-hidden").split(link).join(PORTAL + "#signin-link-hidden") : html; // never store a live sign-in link
  const row = { sent_by: me, sent_by_role: isAdm ? "admin" : "manager", kind, partner_id: pid, to_email: [to], subject, html: stored, text_body: body,
    status: r.ok ? "sent" : "failed", resend_id: rj?.id || null, error: r.ok ? null : JSON.stringify(rj).slice(0, 500) };
  const { data: ins } = await svc.from("sent_emails").insert(row).select("id").single();
  await svc.from("activity_log").insert({ actor_email: me, actor_role: row.sent_by_role, action: kind === "invite" ? "invite.email" : kind === "email" ? "email.partner" : "team.invite", target: pid || to,
    details: { email: to, subject, ok: r.ok, sent_email_id: ins?.id, edited: body !== def.body || subject !== def.subject, template: b.template || null }, source: "app" });
  return r.ok ? json({ ok: true, id: ins?.id, to }) : json({ error: "Email service refused it", detail: rj }, 502);
});
