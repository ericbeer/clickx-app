-- Email alerts for partner ad-unit requests.
--  submitted          -> email Eric + Jimmy with what changed and a one-tap approve link
--  approved/rejected  -> email the partner so they don't have to log in
-- Fired by a trigger (pg_net) so it works however the status changes.

alter table unit_drafts add column if not exists alerted_at timestamptz;

insert into app_secrets(key, value) values
  ('unit_alert_hook_secret', replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')),
  ('unit_approve_link_secret', replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''))
on conflict (key) do nothing;

/* Review core, shared by the admin portal and the emailed approve link (service role only) */
create or replace function _unit_review(p_draft bigint, p_approve boolean, p_note text, p_reviewer uuid, p_via text)
returns integer language plpgsql security definer set search_path=public as $$
declare d unit_drafts; c jsonb; pg integer; u jsonb; a jsonb; uid bigint; keep bigint[]; aid bigint;
begin
  select * into d from unit_drafts where id=p_draft for update;
  if d.id is null or d.status <> 'submitted' then raise exception 'This request is not waiting for approval.'; end if;
  if not p_approve then
    update unit_drafts set status='rejected', admin_note=p_note, reviewed_at=now(), reviewed_by=p_reviewer, updated_at=now() where id=d.id;
    insert into activity_log(actor_email, actor_role, action, target, details, source)
      values (coalesce((select email from auth.users where id=p_reviewer),'email link'),'admin','units.draft_reject',d.id::text,jsonb_build_object('partner',d.partner_id,'note',p_note),p_via);
    return d.page_id;
  end if;
  c := _unit_clean(d.payload);
  pg := d.page_id;
  if pg is null then
    insert into ad_pages(name,headline,partner_id,layouts,layout_mode,show_thanks,status)
    values (c->>'name',c->>'headline',d.partner_id,array(select jsonb_array_elements_text(c->'layouts')),c->>'layout_mode',(c->>'show_thanks')::boolean,'active') returning id into pg;
  else
    if not exists (select 1 from ad_pages where id=pg and partner_id=d.partner_id) then raise exception 'Page no longer belongs to this partner.'; end if;
    update ad_pages set name=c->>'name',headline=c->>'headline',layouts=array(select jsonb_array_elements_text(c->'layouts')),layout_mode=c->>'layout_mode',show_thanks=(c->>'show_thanks')::boolean where id=pg;
  end if;
  for u in select * from jsonb_array_elements(c->'units') loop
    uid := null;
    select id into uid from ad_units where page_id=pg and slot=(u->>'slot')::int;
    if uid is null then insert into ad_units(page_id,slot,mode) values (pg,(u->>'slot')::int,u->>'mode') returning id into uid;
    else update ad_units set mode=u->>'mode' where id=uid; end if;
    keep := '{}';
    for a in select * from jsonb_array_elements(u->'ads') loop
      aid := (a->>'id')::bigint;
      if aid is not null and exists (select 1 from unit_ads where id=aid and unit_id=uid) then
        update unit_ads set offer_id=(a->>'offer_id')::int,title=a->>'title',subtitle=a->>'subtitle',icon=a->>'icon',kw=a->>'kw',weight=(a->>'weight')::int,
          status=case when a->>'status'='paused' then 'paused' when status='auto_paused' then 'auto_paused' else 'active' end where id=aid;
      else
        insert into unit_ads(unit_id,offer_id,title,subtitle,icon,kw,weight,status) values (uid,(a->>'offer_id')::int,a->>'title',a->>'subtitle',a->>'icon',a->>'kw',(a->>'weight')::int,a->>'status') returning id into aid;
      end if;
      keep := keep || aid;
    end loop;
    update unit_ads set status='archived' where unit_id=uid and status <> 'archived' and not (id = any(keep));
  end loop;
  update unit_ads set status='archived' where status <> 'archived' and unit_id in
    (select id from ad_units where page_id=pg and slot not in (select (x->>'slot')::int from jsonb_array_elements(c->'units') x));
  update unit_drafts set status='approved', admin_note=p_note, reviewed_at=now(), reviewed_by=p_reviewer, applied_page=pg, updated_at=now() where id=d.id;
  insert into activity_log(actor_email, actor_role, action, target, details, source)
    values (coalesce((select email from auth.users where id=p_reviewer),'email link'),'admin','units.draft_approve',d.id::text,jsonb_build_object('partner',d.partner_id,'page',pg),p_via);
  return pg;
end $$;

create or replace function admin_review_unit_draft(p_draft bigint, p_approve boolean, p_note text default null)
returns integer language plpgsql security definer set search_path=public as $$
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  return _unit_review(p_draft, p_approve, p_note, auth.uid(), 'app');
end $$;

revoke all on function _unit_review(bigint,boolean,text,uuid,text) from public, anon, authenticated;
grant execute on function _unit_review(bigint,boolean,text,uuid,text) to service_role;
grant execute on function _unit_clean(jsonb) to service_role;

/* Trigger: tell the unit-alerts function when a request is submitted or reviewed */
create or replace function _unit_draft_alert() returns trigger language plpgsql security definer set search_path=public as $$
declare sec text;
begin
  if new.status in ('submitted','approved','rejected') and (tg_op = 'INSERT' or old.status is distinct from new.status or (new.status='submitted' and old.payload is distinct from new.payload)) then
    select value into sec from app_secrets where key='unit_alert_hook_secret';
    perform net.http_post(
      url := 'https://hobdvsauyrtekgsyzlvm.supabase.co/functions/v1/unit-alerts',
      headers := jsonb_build_object('content-type','application/json','x-hook-secret',sec),
      body := jsonb_build_object('draft_id', new.id, 'event', new.status));
  end if;
  return new;
end $$;
drop trigger if exists unit_draft_alert on unit_drafts;
create trigger unit_draft_alert after insert or update on unit_drafts for each row execute function _unit_draft_alert();
