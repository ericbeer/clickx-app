-- Rework: a keyword is NOT a new offer. The offer is the category (e.g. 101 Car Accident Attorney);
-- keywords rotate INSIDE the offer. Partner links stay the same.
--  * offer_keywords rows with partner_id null  -> rotate for every partner on that offer
--    (alongside the offer's default keywords, which stay in the rotation as one entry)
--  * rows with partner_id set                  -> rotate only on that partner's link for that offer
--    (when a partner has active keywords on an offer, only theirs rotate on their link)
--  * up to 5 active keywords per offer (all partners) and 5 per partner per offer
--  * the keyword picked is saved on each click so revenue can be reported per keyword

create table if not exists offer_keywords (
  id bigserial primary key,
  offer_id integer not null references offers(id) on delete cascade,
  partner_id text references partners(id) on delete cascade,
  keyword text not null,
  weight integer not null default 100 check (weight between 0 and 1000),
  status text not null default 'active' check (status in ('active','paused')),
  source text,
  added_by text,
  created_at timestamptz not null default now()
);
create unique index if not exists offer_keywords_uniq on offer_keywords(offer_id, coalesce(partner_id,''), keyword);
alter table offer_keywords enable row level security;
drop policy if exists admin_all on offer_keywords;
create policy admin_all on offer_keywords for all using (is_admin()) with check (is_admin());
drop policy if exists mgr_read on offer_keywords;
create policy mgr_read on offer_keywords for select using (is_manager());

alter table clicks add column if not exists kw text;
alter table keyword_requests drop constraint if exists keyword_requests_parent_offer_id_fkey;
alter table keyword_requests add constraint keyword_requests_parent_offer_id_fkey foreign key (parent_offer_id) references offers(id) on delete cascade;
insert into settings(key, value) values ('kw_max_active', '5'::jsonb) on conflict (key) do nothing;

/* Add (or re-activate) a keyword in an offer's rotation. Enforces the active cap. */
create or replace function _kw_add(p_kw text, p_offer integer, p_partner text, p_actor text, p_role text, p_via text)
returns bigint language plpgsql security definer set search_path=public as $$
declare o offers; kid bigint; cap int; n int;
begin
  select * into o from offers where id = p_offer;
  if o.id is null or o.status <> 'active' or o.owner_partner_id is not null then raise exception 'Pick an active offer.'; end if;
  cap := coalesce((select (value#>>'{}')::int from settings where key='kw_max_active'), 5);
  select id into kid from offer_keywords where offer_id = o.id and partner_id is not distinct from p_partner and keyword = p_kw;
  if kid is not null and exists (select 1 from offer_keywords where id = kid and status = 'active') then return kid; end if;
  select count(*) into n from offer_keywords where offer_id = o.id and partner_id is not distinct from p_partner and status = 'active';
  if n >= cap then raise exception '% already has % keywords rotating%. Pause one first.', o.name, cap, case when p_partner is null then '' else ' on this link' end; end if;
  if kid is not null then update offer_keywords set status='active' where id = kid;
  else insert into offer_keywords(offer_id, partner_id, keyword, source, added_by) values (o.id, p_partner, p_kw, p_via, p_actor) returning id into kid; end if;
  insert into activity_log(actor_email, actor_role, action, target, details, source)
  values (coalesce(p_actor,'?'), p_role, 'offer.keyword_add', o.id::text, jsonb_build_object('keyword',p_kw,'partner',p_partner,'id',kid), p_via);
  return kid;
end $$;

/* Admin: add keyword(s) to an offer's rotation. p_partner null = every partner. Comma or newline separated. */
create or replace function admin_add_offer_keyword(p_keyword text, p_offer integer, p_partner text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare k text; kw text; bad text; added text[] := '{}'; errs text[] := '{}';
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  if p_partner is not null and not exists (select 1 from partners where id = upper(p_partner)) then raise exception 'Unknown partner %.', p_partner; end if;
  for k in select unnest(regexp_split_to_array(coalesce(p_keyword,''), '[,\n]')) loop
    kw := _kw_clean(k);
    if kw is null then continue; end if;
    bad := _kw_problem(kw);
    if bad is not null and bad not like '%advertisers%' then errs := errs || (kw || ': ' || bad); continue; end if;
    begin
      perform _kw_add(kw, p_offer, upper(nullif(p_partner,'')), my_email(), 'admin', 'app');
      added := added || kw;
    exception when others then errs := errs || (kw || ': ' || sqlerrm); end;
  end loop;
  if cardinality(added) = 0 and cardinality(errs) = 0 then raise exception 'Type a keyword first.'; end if;
  return jsonb_build_object('added', to_jsonb(added), 'errors', to_jsonb(errs), 'offer_id', p_offer);
end $$;

/* Pause / resume / remove a rotation keyword. Admins: any. Partners: their own. */
create or replace function set_offer_keyword(p_id bigint, p_action text, p_weight integer default null)
returns void language plpgsql security definer set search_path=public as $$
declare k offer_keywords; me text; cap int; n int;
begin
  select * into k from offer_keywords where id = p_id;
  if k.id is null then raise exception 'Keyword not found.'; end if;
  if not is_admin() then
    select id into me from partners where user_id = auth.uid() and status = 'active' and kw_offers <> 'off';
    if me is null or k.partner_id is distinct from me then raise exception 'Not allowed.'; end if;
  end if;
  if p_action = 'remove' then delete from offer_keywords where id = k.id;
  elsif p_action = 'pause' then update offer_keywords set status='paused' where id = k.id;
  elsif p_action = 'resume' then
    cap := coalesce((select (value#>>'{}')::int from settings where key='kw_max_active'), 5);
    select count(*) into n from offer_keywords where offer_id = k.offer_id and partner_id is not distinct from k.partner_id and status='active';
    if n >= cap then raise exception 'Already % keywords rotating. Pause one first.', cap; end if;
    update offer_keywords set status='active' where id = k.id;
  elsif p_action = 'weight' and is_admin() then update offer_keywords set weight = greatest(0, least(1000, coalesce(p_weight,100))) where id = k.id;
  else raise exception 'Unknown action.'; end if;
  insert into activity_log(actor_email, actor_role, action, target, details, source)
  values (coalesce(my_email(),'?'), case when is_admin() then 'admin' else 'partner' end, 'offer.keyword_'||p_action, k.offer_id::text,
          jsonb_build_object('keyword',k.keyword,'partner',k.partner_id,'id',k.id,'weight',p_weight), 'app');
end $$;

/* Partner: add a keyword to their own rotation on an offer (instant) or request it (approval). */
drop function if exists partner_keyword_offer(text, integer);
create or replace function partner_add_keyword(p_keyword text, p_offer integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p partners; kw text := _kw_clean(p_keyword); bad text; rid bigint; cap int; n int;
begin
  select * into p from partners where user_id = auth.uid() and status = 'active';
  if p.id is null then raise exception 'Partners only.'; end if;
  if p.kw_offers = 'off' then raise exception 'Keywords aren''t switched on for your account. Message us to turn them on.'; end if;
  bad := _kw_problem(kw);
  if bad is not null then raise exception '%', bad; end if;
  if not exists (select 1 from offers where id = p_offer and status = 'active' and owner_partner_id is null) then raise exception 'Pick one of your offers.'; end if;
  if exists (select 1 from offer_keywords where offer_id = p_offer and partner_id = p.id and keyword = kw and status = 'active') then
    return jsonb_build_object('status','live','keyword',kw,'offer_id',p_offer,'existing',true); end if;
  select id into rid from keyword_requests where partner_id = p.id and keyword = kw and parent_offer_id = p_offer and status = 'pending';
  if rid is not null then return jsonb_build_object('status','pending','request_id',rid,'keyword',kw,'existing',true); end if;
  cap := coalesce((select (value#>>'{}')::int from settings where key='kw_daily_cap'), 25);
  select count(*) into n from keyword_requests where partner_id = p.id and created_at > now() - interval '1 day';
  if n >= cap then raise exception 'You''ve reached today''s limit of % keywords. Try again tomorrow.', cap; end if;
  if p.kw_offers = 'instant' then
    perform _kw_add(kw, p_offer, p.id, coalesce(p.email,p.id), 'partner', 'app');
    insert into keyword_requests(partner_id, keyword, parent_offer_id, status, instant, reviewed_at, reviewed_by)
    values (p.id, kw, p_offer, 'approved', true, now(), 'instant');
    return jsonb_build_object('status','live','keyword',kw,'offer_id',p_offer);
  end if;
  insert into keyword_requests(partner_id, keyword, parent_offer_id) values (p.id, kw, p_offer) returning id into rid;
  insert into activity_log(actor_email, actor_role, action, target, details, source)
  values (coalesce(p.email,p.id), 'partner', 'offer.keyword_request', rid::text, jsonb_build_object('keyword',kw,'offer',p_offer), 'app');
  return jsonb_build_object('status','pending','request_id',rid,'keyword',kw);
end $$;

/* Approve = add to that partner's rotation on the offer (no new offer). */
create or replace function _kw_review(p_req bigint, p_approve boolean, p_parent integer, p_note text, p_reviewer text, p_via text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r keyword_requests;
begin
  select * into r from keyword_requests where id = p_req for update;
  if r.id is null or r.status <> 'pending' then raise exception 'This request is not waiting for approval.'; end if;
  if not p_approve then
    update keyword_requests set status='rejected', admin_note=nullif(btrim(p_note),''), reviewed_at=now(), reviewed_by=coalesce(p_reviewer,'email link') where id=r.id;
    insert into activity_log(actor_email, actor_role, action, target, details, source)
    values (coalesce(p_reviewer,'email link'),'admin','offer.keyword_reject',r.id::text,jsonb_build_object('partner',r.partner_id,'keyword',r.keyword,'note',p_note),p_via);
    return jsonb_build_object('status','rejected');
  end if;
  perform _kw_add(r.keyword, coalesce(p_parent, r.parent_offer_id), r.partner_id, coalesce(p_reviewer,'email link'), 'admin', p_via);
  update keyword_requests set status='approved', parent_offer_id=coalesce(p_parent, r.parent_offer_id),
         admin_note=nullif(btrim(p_note),''), reviewed_at=now(), reviewed_by=coalesce(p_reviewer,'email link') where id=r.id;
  return jsonb_build_object('status','approved','offer_id',coalesce(p_parent, r.parent_offer_id));
end $$;

/* Partner: their rotation keywords + requests, with clicks / payable per keyword (last 30 days). */
create or replace function my_offer_keywords(p_as text default null)
returns table(id bigint, kind text, offer_id integer, offer_name text, keyword text, status text, note text, clicks bigint, payable bigint, created_at timestamptz)
language sql stable security definer set search_path=public as $$
  with me as (select _unit_pid(p_as) pid)
  select k.id, 'keyword', k.offer_id, o.name, k.keyword, k.status, null::text,
    (select count(*) from clicks c where c.partner_id=me.pid and c.offer_id=k.offer_id and c.kw=k.keyword and not c.is_bot and c.created_at > now()-interval '30 days'),
    (select count(*) from events e join clicks c on c.id=e.click_id where e.event='click' and c.partner_id=me.pid and c.offer_id=k.offer_id and c.kw=k.keyword and c.created_at > now()-interval '30 days'),
    k.created_at
  from offer_keywords k join offers o on o.id=k.offer_id, me where k.partner_id = me.pid
  union all
  select r.id, 'request', r.parent_offer_id, o.name, r.keyword, r.status, r.admin_note, 0, 0, r.created_at
  from keyword_requests r join offers o on o.id=r.parent_offer_id, me where r.partner_id = me.pid and r.status in ('pending','rejected')
  order by created_at desc
$$;
drop function if exists my_keyword_requests(text);

/* Admin: every rotation keyword with clicks / payable / revenue for a date range. */
create or replace function admin_keyword_stats(p_start date, p_end date)
returns table(id bigint, offer_id integer, partner_id text, keyword text, status text, weight integer, clicks bigint, payable bigint, revenue numeric)
language plpgsql stable security definer set search_path=public as $$
begin
  if not (is_admin() or is_manager()) then raise exception 'not allowed'; end if;
  return query
  with c as (select c.offer_id, c.partner_id, c.kw, count(*) n,
               count(e.click_id) p, coalesce(sum(coalesce(e.final_revenue,e.revenue)),0) r
             from clicks c left join events e on e.click_id=c.id and e.event='click'
             where not c.is_bot and c.kw is not null and c.created_at >= p_start and c.created_at < p_end + 1 group by 1,2,3)
  select k.id, k.offer_id, k.partner_id, k.keyword, k.status, k.weight,
    coalesce((select sum(n) from c where c.offer_id=k.offer_id and c.kw=k.keyword and (k.partner_id is null or c.partner_id=k.partner_id)),0)::bigint,
    coalesce((select sum(p) from c where c.offer_id=k.offer_id and c.kw=k.keyword and (k.partner_id is null or c.partner_id=k.partner_id)),0)::bigint,
    coalesce((select sum(r) from c where c.offer_id=k.offer_id and c.kw=k.keyword and (k.partner_id is null or c.partner_id=k.partner_id)),0)
  from offer_keywords k order by k.offer_id, k.partner_id nulls first, k.id;
end $$;

revoke all on function _kw_add(text,integer,text,text,text,text) from public, anon, authenticated;
revoke all on function admin_add_offer_keyword(text,integer,text), set_offer_keyword(bigint,text,integer), partner_add_keyword(text,integer),
  my_offer_keywords(text), admin_keyword_stats(date,date) from public, anon;
grant execute on function admin_add_offer_keyword(text,integer,text), set_offer_keyword(bigint,text,integer), partner_add_keyword(text,integer),
  my_offer_keywords(text), admin_keyword_stats(date,date) to authenticated;
drop function if exists admin_create_keyword_offer(text, integer, text);

/* Click: pick the keyword from the rotation and save it on the click. */
create or replace function resolve_offer_click(p_offer integer, p_partner text, p_s1 text, p_s2 text, p_s3 text, p_s4 text, p_s5 text, p_ip text, p_country text, p_ua text, p_ref text)
returns jsonb language plpgsql security definer set search_path to 'public','extensions' as $function$
declare p partners; o offers; d offer_destinations; t offers; total int; r numeric; acc int := 0; cid text; bot boolean; redir boolean;
        kw text; kt int; ka int; kr record; mine boolean;
begin
  select * into p from partners where id = upper(p_partner) and status = 'active';
  if not found then return null; end if;
  select * into o from offers where id = p_offer and status = 'active';
  if not found then return null; end if;
  if o.owner_partner_id is not null and o.owner_partner_id <> p.id then return null; end if;
  if o.parent_offer_id is not null and not exists (select 1 from offers where id = o.parent_offer_id and status = 'active') then return null; end if;
  select coalesce(sum(weight),0) into total from offer_destinations where offer_id = o.id and weight > 0;
  if total = 0 then return null; end if;
  r := random() * total;
  for d in select * from offer_destinations where offer_id = o.id and weight > 0 order by position loop
    acc := acc + d.weight;
    exit when r < acc;
  end loop;
  redir := d.target_offer_id is distinct from o.id;
  if d.target_offer_id is not null then
    select * into t from offers where id = d.target_offer_id;
    kw := d.kw;
    if kw is null then
      -- partner's own keywords on this offer win; otherwise offer-wide keywords + the default keywords
      mine := exists (select 1 from offer_keywords where offer_id = t.id and partner_id = p.id and status='active' and weight > 0);
      select coalesce(sum(weight),0) into kt from offer_keywords
        where offer_id = t.id and status='active' and weight > 0 and (case when mine then partner_id = p.id else partner_id is null end);
      if kt > 0 then
        if not mine and coalesce(t.default_kw,'') <> '' then kt := kt + 100; end if;
        r := random() * kt; ka := 0;
        for kr in select keyword, weight from offer_keywords
            where offer_id = t.id and status='active' and weight > 0 and (case when mine then partner_id = p.id else partner_id is null end) order by id loop
          ka := ka + kr.weight;
          if r < ka then kw := kr.keyword; exit; end if;
        end loop;
      end if;
      if kw is null then kw := t.default_kw; end if;
    end if;
  end if;
  cid := 'cx' || encode(gen_random_bytes(8), 'hex');
  bot := coalesce(p_ua,'') ~* '(bot|crawl|spider|facebookexternalhit|preview|headless|curl|wget|python)';
  insert into clicks(id, partner_id, offer_id, requested_offer_id, offer_destination_id, s1,s2,s3,s4,s5, ip, country, user_agent, referer, is_bot,
                     redirected, partner_visible, partner_share_pct, kw)
  values (cid, p.id, d.target_offer_id, o.id, d.id, p_s1,p_s2,p_s3,p_s4,p_s5, p_ip, p_country, left(p_ua,500), left(p_ref,500), bot,
          redir, case when redir then d.partner_visible else true end,
          case when redir then case when d.partner_visible then d.partner_share_pct else 0 end end, kw);
  if d.target_offer_id is not null then
    return jsonb_build_object('click_id', cid, 'partner_id', p.id, 'base_url', t.base_url, 'kw', kw, 'type', 'offer');
  end if;
  return jsonb_build_object('click_id', cid, 'partner_id', p.id, 'custom_url', d.custom_url, 'type', 'custom');
end $function$;

/* Clean up the test keyword-offer 111: its one test click moves to 101, the keyword joins 101's rotation for the test partner. */
update clicks set offer_id = 101 where offer_id = 111;
update clicks set requested_offer_id = 101 where requested_offer_id = 111;
update keyword_requests set parent_offer_id = 101, offer_id = null where offer_id = 111 or parent_offer_id = 111;
delete from offer_destinations where offer_id = 111 or target_offer_id = 111;
delete from offers where id = 111;
insert into offer_keywords(offer_id, partner_id, keyword, source, added_by)
values (101, null, 'truck accident lawyer', 'migration', 'eric (approved rework)')
on conflict do nothing;
