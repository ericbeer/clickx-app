-- Partner self-serve ad units, with admin approval.
-- Partners (when switched on) edit a DRAFT of their own pages and submit it.
-- Nothing reaches the live tables (ad_pages / ad_units / unit_ads) until an admin approves.

alter table partners add column if not exists can_manage_units boolean not null default false;

create table if not exists unit_drafts (
  id           bigserial primary key,
  partner_id   text not null references partners(id),
  page_id      integer references ad_pages(id),          -- null = request for a new page
  payload      jsonb not null,
  status       text not null default 'draft' check (status in ('draft','submitted','approved','rejected','withdrawn')),
  admin_note   text,
  submitted_at timestamptz,
  reviewed_at  timestamptz,
  reviewed_by  uuid,
  applied_page integer,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists unit_drafts_open on unit_drafts(partner_id, page_id) where status in ('draft','submitted');
alter table unit_drafts enable row level security;
drop policy if exists admin_all on unit_drafts;
create policy admin_all on unit_drafts for all using (is_admin()) with check (is_admin());
drop policy if exists mgr_read on unit_drafts;
create policy mgr_read on unit_drafts for select using (is_manager());
-- partners never touch the table directly; only through the functions below

/* who am I as a partner (view-as is read only) */
create or replace function _unit_pid(p_as text) returns text language plpgsql stable security definer set search_path=public as $$
declare pid text;
begin
  if p_as is not null and (is_admin() or is_manager()) then return p_as; end if;
  select id into pid from partners where user_id = auth.uid() and status = 'active';
  return pid;
end $$;

/* Everything the partner Ad units screen needs: live content of the pages they can run, their drafts, offers to pick from */
create or replace function my_unit_editor(p_as text default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare pid text; can boolean;
begin
  pid := _unit_pid(p_as);
  if pid is null then return null; end if;
  select can_manage_units into can from partners where id = pid;
  return jsonb_build_object(
    'partner', pid,
    'can_manage', coalesce(can,false),
    'read_only', p_as is not null,
    'strike', coalesce((select value from settings where key='unit_strike_words'), '["free"]'::jsonb),
    'offers', coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name) order by o.id) from offers o where o.status='active'),'[]'),
    'pages', coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'name',p.name,'headline',p.headline,'layouts',p.layouts,'layout_mode',p.layout_mode,'show_thanks',p.show_thanks,
        'owned', p.partner_id is not null,
        'units', coalesce((select jsonb_agg(jsonb_build_object('slot',u.slot,'mode',u.mode,
            'ads', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'offer_id',a.offer_id,'title',a.title,'subtitle',a.subtitle,'icon',a.icon,'kw',a.kw,'weight',a.weight,'auto_share',a.auto_share,'status',a.status) order by a.id)
                             from unit_ads a where a.unit_id=u.id and a.status <> 'archived'),'[]')) order by u.slot)
          from ad_units u where u.page_id=p.id),'[]')) order by p.id)
      from ad_pages p where p.status='active' and (p.partner_id is null or p.partner_id = pid)),'[]'),
    'drafts', coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'page_id',d.page_id,'payload',d.payload,'status',d.status,'admin_note',d.admin_note,'submitted_at',d.submitted_at,'reviewed_at',d.reviewed_at,'updated_at',d.updated_at) order by d.id desc)
      from (select distinct on (coalesce(page_id,-id)) * from unit_drafts where partner_id = pid and status <> 'withdrawn' order by coalesce(page_id,-id), id desc) d),'[]')
  );
end $$;

/* Clean and check a draft payload; raises on anything not allowed */
create or replace function _unit_clean(p jsonb) returns jsonb language plpgsql stable security definer set search_path=public as $$
declare u jsonb; a jsonb; units jsonb := '[]'; ads jsonb; lay text[]; strike text[]; k text; w text; nads int := 0;
begin
  select coalesce(array_agg(x),'{free}') into strike from jsonb_array_elements_text(coalesce((select value from settings where key='unit_strike_words'),'["free"]')) x;
  select coalesce(array_agg(distinct x),'{}') into lay from jsonb_array_elements_text(coalesce(p->'layouts','[]')) x where x in ('A','B','C','D','E','F');
  if array_length(lay,1) is null then raise exception 'Pick at least one layout.'; end if;
  if jsonb_array_length(coalesce(p->'units','[]')) > 12 then raise exception 'Up to 12 units per page.'; end if;
  for u in select * from jsonb_array_elements(coalesce(p->'units','[]')) loop
    ads := '[]';
    if jsonb_array_length(coalesce(u->'ads','[]')) > 10 then raise exception 'Up to 10 ads per unit.'; end if;
    for a in select * from jsonb_array_elements(coalesce(u->'ads','[]')) loop
      if not exists (select 1 from offers where id = (a->>'offer_id')::int and status='active') then raise exception 'Pick an active offer for every ad.'; end if;
      if length(coalesce(a->>'title','')) < 2 or length(a->>'title') > 60 then raise exception 'Each ad needs a title (2–60 characters).'; end if;
      if length(coalesce(a->>'subtitle','')) > 80 then raise exception 'Subtitles: 80 characters max.'; end if;
      foreach k in array string_to_array(coalesce(nullif(a->>'kw',''),''),',') loop
        foreach w in array strike loop
          if replace(k,'+',' ') ~* ('\m'||w||'\M') then raise exception 'Keyword "%" has a blocked word (%).', replace(k,'+',' '), w; end if;
        end loop;
      end loop;
      if coalesce(array_length(string_to_array(nullif(a->>'kw',''),','),1),0) > 5 then raise exception 'Use 5 keywords or fewer.'; end if;
      nads := nads + 1;
      ads := ads || jsonb_build_object('id', nullif(a->>'id','')::bigint, 'offer_id',(a->>'offer_id')::int,'title',left(a->>'title',60),'subtitle',nullif(left(coalesce(a->>'subtitle',''),80),''),
        'icon', case when a->>'icon' in ('sun','car','home','cash','book','code','scale','briefcase','shield','spark','pulse') then a->>'icon' else 'spark' end,
        'kw', nullif(a->>'kw',''), 'weight', greatest(0,least(100,coalesce((a->>'weight')::int,0))),
        'status', case when a->>'status' = 'paused' then 'paused' else 'active' end);
    end loop;
    units := units || jsonb_build_object('slot',(u->>'slot')::int,'mode',case when u->>'mode'='manual' then 'manual' else 'auto' end,'ads',ads);
  end loop;
  if nads = 0 then raise exception 'Add at least one ad.'; end if;
  return jsonb_build_object('name',left(coalesce(nullif(trim(p->>'name'),''),'My page'),60),'headline',nullif(left(trim(coalesce(p->>'headline','')),90),''),
    'layouts',to_jsonb(lay),'layout_mode',case when p->>'layout_mode'='manual' then 'manual' else 'auto' end,'show_thanks',coalesce((p->>'show_thanks')::boolean,true),'units',units);
end $$;

/* Partner saves a draft (p_submit = send it to us for approval) */
create or replace function partner_save_unit_draft(p_page integer, p_payload jsonb, p_submit boolean default false, p_draft bigint default null)
returns bigint language plpgsql security definer set search_path=public as $$
declare pid text; can boolean; clean jsonb; did bigint;
begin
  select id, can_manage_units into pid, can from partners where user_id = auth.uid() and status='active';
  if pid is null then raise exception 'Not a partner account.'; end if;
  if not coalesce(can,false) then raise exception 'Ad unit editing is not turned on for your account. Ask Intent Calls.'; end if;
  if p_page is not null and not exists (select 1 from ad_pages where id=p_page and partner_id=pid and status <> 'archived') then raise exception 'You can only edit your own pages.'; end if;
  clean := _unit_clean(p_payload);
  select id into did from unit_drafts where partner_id=pid and status in ('draft','submitted')
     and ((p_page is not null and page_id=p_page) or (p_page is null and page_id is null and id = p_draft)) order by id desc limit 1;
  if did is null then
    insert into unit_drafts(partner_id,page_id,payload,status,submitted_at) values (pid,p_page,clean,case when p_submit then 'submitted' else 'draft' end,case when p_submit then now() end) returning id into did;
  else
    update unit_drafts set payload=clean, status=case when p_submit then 'submitted' else 'draft' end, submitted_at=case when p_submit then now() else null end, updated_at=now() where id=did;
  end if;
  perform log_action(case when p_submit then 'units.draft_submit' else 'units.draft_save' end, did::text, jsonb_build_object('page',p_page));
  return did;
end $$;

create or replace function partner_withdraw_unit_draft(p_draft bigint) returns void language plpgsql security definer set search_path=public as $$
declare pid text;
begin
  select id into pid from partners where user_id = auth.uid();
  update unit_drafts set status='withdrawn', updated_at=now() where id=p_draft and partner_id=pid and status in ('draft','submitted');
  perform log_action('units.draft_withdraw', p_draft::text, null);
end $$;

/* Admin approves (applies to the live tables) or rejects with a note */
create or replace function admin_review_unit_draft(p_draft bigint, p_approve boolean, p_note text default null)
returns integer language plpgsql security definer set search_path=public as $$
declare d unit_drafts; c jsonb; pg integer; u jsonb; a jsonb; uid bigint; keep bigint[]; aid bigint;
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  select * into d from unit_drafts where id=p_draft for update;
  if d.id is null or d.status <> 'submitted' then raise exception 'This request is not waiting for approval.'; end if;
  if not p_approve then
    update unit_drafts set status='rejected', admin_note=p_note, reviewed_at=now(), reviewed_by=auth.uid(), updated_at=now() where id=d.id;
    perform log_action('units.draft_reject', d.id::text, jsonb_build_object('partner',d.partner_id,'note',p_note));
    return d.page_id;
  end if;
  c := _unit_clean(d.payload);   -- re-check at approval time (offers may have changed)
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
  -- units the partner removed: archive their ads (history and reports are kept)
  update unit_ads set status='archived' where status <> 'archived' and unit_id in
    (select id from ad_units where page_id=pg and slot not in (select (x->>'slot')::int from jsonb_array_elements(c->'units') x));
  update unit_drafts set status='approved', admin_note=p_note, reviewed_at=now(), reviewed_by=auth.uid(), applied_page=pg, updated_at=now() where id=d.id;
  perform log_action('units.draft_approve', d.id::text, jsonb_build_object('partner',d.partner_id,'page',pg));
  return pg;
end $$;

revoke all on function _unit_pid(text), _unit_clean(jsonb) from public, anon, authenticated;
revoke all on function my_unit_editor(text), partner_save_unit_draft(integer,jsonb,boolean,bigint), partner_withdraw_unit_draft(bigint), admin_review_unit_draft(bigint,boolean,text) from public, anon;
grant execute on function my_unit_editor(text), partner_save_unit_draft(integer,jsonb,boolean,bigint), partner_withdraw_unit_draft(bigint), admin_review_unit_draft(bigint,boolean,text) to authenticated;
