// Admin/manager-only: see partner logins and create or reset a partner's password.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who } = await svc.auth.getUser(jwt);
  const me = who?.user;
  if (!me) return json({ error: "Not signed in" }, 401);
  const isAdmin = !!(await svc.from("admins").select("user_id").eq("user_id", me.id)).data?.length;
  const isMgr = !isAdmin && !!(await svc.from("managers").select("user_id").eq("user_id", me.id)).data?.length;
  if (!isAdmin && !isMgr) return json({ error: "Admins and account managers only" }, 403);

  const body = await req.json().catch(() => ({}));
  let q = svc.from("partners").select("id,email,account_manager,user_id");
  if (isMgr) q = q.ilike("account_manager", me.email!);
  const { data: partners } = await q;
  const mine = partners || [];

  // map of email -> auth user
  const users: Record<string, any> = {};
  for (let page = 1; page < 50; page++) {
    const { data } = await svc.auth.admin.listUsers({ page, perPage: 1000 });
    (data?.users || []).forEach((u) => { if (u.email) users[u.email.toLowerCase()] = u; });
    if (!data || data.users.length < 1000) break;
  }

  if (body.action === "status") {
    return json({
      logins: mine.map((p) => {
        const u = p.email ? users[p.email.toLowerCase()] : null;
        return { id: p.id, has_login: !!u, last_sign_in: u?.last_sign_in_at ?? null, has_password: !!u?.user_metadata?.pw_set };
      }),
    });
  }

  if (body.action === "set_password") {
    const p = mine.find((x) => x.id === body.partner_id);
    if (!p) return json({ error: "Partner not found" }, 404);
    if (!p.email) return json({ error: "Add a login email for this partner first" }, 400);
    const pw = String(body.password || "");
    if (pw.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);
    let u = users[p.email.toLowerCase()];
    if (u) {
      const r = await svc.auth.admin.updateUserById(u.id, { password: pw, email_confirm: true, user_metadata: { ...u.user_metadata, pw_set: true } });
      if (r.error) return json({ error: r.error.message }, 400);
    } else {
      const r = await svc.auth.admin.createUser({ email: p.email, password: pw, email_confirm: true, user_metadata: { pw_set: true } });
      if (r.error) return json({ error: r.error.message }, 400);
      u = r.data.user;
    }
    await svc.from("partners").update({ user_id: u.id }).eq("id", p.id);
    return json({ ok: true, created: !users[p.email.toLowerCase()] });
  }

  return json({ error: "Unknown action" }, 400);
});
