-- Keyword offers: type a keyword, get a live offer + tracking link.
--  * An admin types a keyword, picks the advertiser campaign it runs on (auto-suggested), and the
--    offer is created right away with its own offer ID and links for every partner (or one partner).
--  * Partners switched on (partners.kw_offers) can do the same for themselves:
--      'instant'  -> their private offer goes live immediately (admins get an FYI email)
--      'approval' -> a request is emailed to admins with one-tap approve; goes live when approved
--  * A keyword offer is a child of an advertiser campaign offer (parent_offer_id). It shares the
--    parent's advertiser URL and payout, passes its own keyword, and rolls up into the parent for
--    OfferBucks reconciliation (OfferBucks reports by campaign, not by keyword).

alter table offers
  add column if not exists parent_offer_id integer references offers(id),
  add column if not exists keyword text,
  add column if not exists owner_partner_id text;        -- null = every partner; set = only that partner sees it
create unique index if not exists offers_kw_uniq on offers(parent_offer_id, keyword, coalesce(owner_partner_id,'')) where keyword is not null;

alter table partners add column if not exists kw_offers text not null default 'off';
do $$ begin
  alter table partners add constraint partners_kw_offers_chk check (kw_offers in ('off','approval','instant'));
exception when duplicate_object then null; end $$;

create table if not exists keyword_requests (
  id bigserial primary key,
  partner_id text not null references partners(id) on delete cascade,
  keyword text not null,
  parent_offer_id integer not null references offers(id),
  status text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  instant boolean not null default false,
  offer_id integer references offers(id),
  admin_note text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text,
  alerted_at timestamptz
);
alter table keyword_requests enable row level security;
drop policy if exists admin_all on keyword_requests;
create policy admin_all on keyword_requests for all using (is_admin()) with check (is_admin());
drop policy if exists mgr_read on keyword_requests;
create policy mgr_read on keyword_requests for select using (is_manager());

insert into settings(key, value) values
  ('kw_blocklist', '["porn","xxx","sex","nude","escort","casino","betting","gambling","viagra","cialis","weed","marijuana","cbd","kratom","steroid","hack","crack","torrent","fake id"]'::jsonb),
  ('kw_daily_cap', '25'::jsonb)
on conflict (key) do nothing;

insert into app_secrets(key, value) values
  ('kw_alert_hook_secret', replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')),
  ('kw_approve_link_secret', replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''))
on conflict (key) do nothing;

/* Normalize a keyword: lowercase, single spaces, letters/digits/space/'&- only. */
create or replace function _kw_clean(p text) returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(regexp_replace(lower(coalesce(p,'')), '[^a-z0-9 ''&-]+', ' ', 'g'), '\s+', ' ', 'g')), '')
$$;

/* Why a keyword can't be used (null = fine). */
create or replace function _kw_problem(p_kw text) returns text language plpgsql stable security definer set search_path=public as $$
declare w text;
begin
  if p_kw is null or length(p_kw) < 3 then return 'Type a keyword (at least 3 letters).'; end if;
  if length(p_kw) > 60 then return 'Keep the keyword under 60 characters.'; end if;
  if array_length(regexp_split_to_array(p_kw, ' '), 1) > 8 then return 'Keep the keyword to 8 words or fewer.'; end if;
  for w in select jsonb_array_elements_text(coalesce((select value from settings where key='kw_blocklist'),'[]'::jsonb)) loop
    if (' '||p_kw||' ') like ('% '||lower(w)||' %') then return 'That keyword isn''t allowed by our advertisers. Try another.'; end if;
  end loop;
  return null;
end $$;

/* Create (or reuse) the keyword offer under a parent campaign offer. Returns the offer ID. */
create or replace function _kw_make_offer(p_kw text, p_parent integer, p_owner text, p_actor text, p_role text, p_via text)
returns integer language plpgsql security definer set search_path=public as $$
declare par offers; oid integer; nm text;
begin
  perform pg_advisory_xact_lock(424242);
  select * into par from offers where id = p_parent;
  if par.id is null or par.status <> 'active' then raise exception 'Pick an active offer to run this keyword on.'; end if;
  if par.parent_offer_id is not null then raise exception 'Pick the main advertiser offer, not another keyword offer.'; end if;
  select id into oid from offers where parent_offer_id = par.id and keyword = p_kw and owner_partner_id is not distinct from p_owner;
  if oid is not null then
    update offers set status = 'active' where id = oid;
    return oid;
  end if;
  nm := initcap(p_kw);
  if exists (select 1 from offers where lower(name) = lower(nm)) then nm := nm || ' · ' || par.name; end if;
  if exists (select 1 from offers where lower(name) = lower(nm)) then nm := nm || ' · ' || coalesce(p_owner,'all'); end if;
  oid := next_offer_id();
  insert into offers(id, name, advertiser_id, base_url, default_kw, status, category, description, payout_type, payout, geos, devices,
                     traffic_allowed, traffic_not_allowed, caps, landing_preview_url, adv_offer_id, notes,
                     parent_offer_id, keyword, owner_partner_id)
  values (oid, nm, par.advertiser_id, par.base_url, replace(p_kw,' ','+'), 'active', par.category,
          'Keyword offer: "' || p_kw || '" on ' || par.name, par.payout_type, par.payout, par.geos, par.devices,
          par.traffic_allowed, par.traffic_not_allowed, par.caps, par.landing_preview_url, par.adv_offer_id,
          'Created from keyword by ' || coalesce(p_actor,'?') || ' via ' || p_via,
          par.id, p_kw, p_owner);
  insert into offer_destinations(offer_id, position, target_offer_id, weight, partner_visible, partner_share_pct)
  values (oid, 1, oid, 100, true, 0);
  insert into activity_log(actor_email, actor_role, action, target, details, source)
  values (coalesce(p_actor,'?'), p_role, 'offer.create_keyword', oid::text,
          jsonb_build_object('keyword', p_kw, 'parent', par.id, 'owner', p_owner), p_via);
  return oid;
end $$;

/* Admin: keyword -> live offer now. p_partner null = every partner can use it. */
create or replace function admin_create_keyword_offer(p_keyword text, p_parent integer, p_partner text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare kw text := _kw_clean(p_keyword); bad text; oid integer;
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  bad := _kw_problem(kw);
  if bad is not null and bad not like '%advertisers%' then raise exception '%', bad; end if;  -- admins may override the blocklist
  if p_partner is not null and not exists (select 1 from partners where id = upper(p_partner)) then raise exception 'Unknown partner %.', p_partner; end if;
  oid := _kw_make_offer(kw, p_parent, upper(nullif(p_partner,'')), my_email(), 'admin', 'app');
  return jsonb_build_object('status','live','offer_id',oid,'keyword',kw,'name',(select name from offers where id=oid));
end $$;

/* Partner: keyword -> live offer (instant) or a request for approval. */
create or replace function partner_keyword_offer(p_keyword text, p_parent integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p partners; kw text := _kw_clean(p_keyword); bad text; oid integer; rid bigint; cap int; n int;
begin
  select * into p from partners where user_id = auth.uid() and status = 'active';
  if p.id is null then raise exception 'Partners only.'; end if;
  if p.kw_offers = 'off' then raise exception 'Keyword offers aren''t switched on for your account. Message us to turn them on.'; end if;
  bad := _kw_problem(kw);
  if bad is not null then raise exception '%', bad; end if;
  if not exists (select 1 from offers where id = p_parent and status = 'active' and parent_offer_id is null and owner_partner_id is null) then
    raise exception 'Pick one of the offers in the list.'; end if;
  -- already live for this partner (theirs, or open to everyone)?
  select id into oid from offers where parent_offer_id = p_parent and keyword = kw and status = 'active'
    and (owner_partner_id is null or owner_partner_id = p.id) order by owner_partner_id nulls first limit 1;
  if oid is not null then return jsonb_build_object('status','live','offer_id',oid,'keyword',kw,'name',(select name from offers where id=oid),'existing',true); end if;
  select id into rid from keyword_requests where partner_id = p.id and keyword = kw and parent_offer_id = p_parent and status = 'pending';
  if rid is not null then return jsonb_build_object('status','pending','request_id',rid,'keyword',kw,'existing',true); end if;
  cap := coalesce((select (value#>>'{}')::int from settings where key='kw_daily_cap'), 25);
  select count(*) into n from keyword_requests where partner_id = p.id and created_at > now() - interval '1 day';
  if n >= cap then raise exception 'You''ve reached today''s limit of % keyword offers. Try again tomorrow.', cap; end if;
  if p.kw_offers = 'instant' then
    oid := _kw_make_offer(kw, p_parent, p.id, coalesce(p.email, p.id), 'partner', 'app');
    insert into keyword_requests(partner_id, keyword, parent_offer_id, status, instant, offer_id, reviewed_at, reviewed_by)
    values (p.id, kw, p_parent, 'approved', true, oid, now(), 'instant');
    return jsonb_build_object('status','live','offer_id',oid,'keyword',kw,'name',(select name from offers where id=oid));
  end if;
  insert into keyword_requests(partner_id, keyword, parent_offer_id) values (p.id, kw, p_parent) returning id into rid;
  insert into activity_log(actor_email, actor_role, action, target, details, source)
  values (coalesce(p.email,p.id), 'partner', 'offer.keyword_request', rid::text, jsonb_build_object('keyword',kw,'parent',p_parent), 'app');
  return jsonb_build_object('status','pending','request_id',rid,'keyword',kw);
end $$;

/* Partner: their keyword requests and offers. */
create or replace function my_keyword_requests(p_as text default null)
returns table(id bigint, keyword text, parent_offer_id integer, parent_name text, status text, offer_id integer, offer_name text, admin_note text, created_at timestamptz)
language sql stable security definer set search_path=public as $$
  select r.id, r.keyword, r.parent_offer_id, po.name, r.status, r.offer_id, o.name, r.admin_note, r.created_at
  from keyword_requests r join offers po on po.id = r.parent_offer_id left join offers o on o.id = r.offer_id
  where r.partner_id = _unit_pid(p_as) and r.status <> 'withdrawn'
  order by r.id desc limit 200
$$;

/* Review core (admin portal + signed email link). */
create or replace function _kw_review(p_req bigint, p_approve boolean, p_parent integer, p_note text, p_reviewer text, p_via text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r keyword_requests; oid integer;
begin
  select * into r from keyword_requests where id = p_req for update;
  if r.id is null or r.status <> 'pending' then raise exception 'This request is not waiting for approval.'; end if;
  if not p_approve then
    update keyword_requests set status='rejected', admin_note=nullif(btrim(p_note),''), reviewed_at=now(), reviewed_by=coalesce(p_reviewer,'email link') where id=r.id;
    insert into activity_log(actor_email, actor_role, action, target, details, source)
    values (coalesce(p_reviewer,'email link'),'admin','offer.keyword_reject',r.id::text,jsonb_build_object('partner',r.partner_id,'keyword',r.keyword,'note',p_note),p_via);
    return jsonb_build_object('status','rejected');
  end if;
  oid := _kw_make_offer(r.keyword, coalesce(p_parent, r.parent_offer_id), r.partner_id, coalesce(p_reviewer,'email link'), 'admin', p_via);
  update keyword_requests set status='approved', offer_id=oid, parent_offer_id=coalesce(p_parent, r.parent_offer_id),
         admin_note=nullif(btrim(p_note),''), reviewed_at=now(), reviewed_by=coalesce(p_reviewer,'email link') where id=r.id;
  return jsonb_build_object('status','approved','offer_id',oid);
end $$;

create or replace function admin_review_keyword_request(p_req bigint, p_approve boolean, p_parent integer default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  return _kw_review(p_req, p_approve, p_parent, p_note, my_email(), 'app');
end $$;

revoke all on function _kw_make_offer(text,integer,text,text,text,text) from public, anon, authenticated;
revoke all on function _kw_review(bigint,boolean,integer,text,text,text) from public, anon, authenticated;
grant execute on function _kw_review(bigint,boolean,integer,text,text,text) to service_role;
revoke all on function admin_create_keyword_offer(text,integer,text) from public, anon;
revoke all on function partner_keyword_offer(text,integer) from public, anon;
revoke all on function admin_review_keyword_request(bigint,boolean,integer,text) from public, anon;
revoke all on function my_keyword_requests(text) from public, anon;
grant execute on function admin_create_keyword_offer(text,integer,text), partner_keyword_offer(text,integer),
  admin_review_keyword_request(bigint,boolean,integer,text), my_keyword_requests(text) to authenticated;

/* Keyword offers follow their parent: new advertiser URL or advertiser carries over. */
create or replace function _kw_follow_parent() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.base_url is distinct from old.base_url or new.advertiser_id is distinct from old.advertiser_id then
    update offers set base_url = new.base_url, advertiser_id = new.advertiser_id where parent_offer_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists kw_follow_parent on offers;
create trigger kw_follow_parent after update on offers for each row when (new.parent_offer_id is null) execute function _kw_follow_parent();

/* Partners only see offers open to everyone, plus their own keyword offers. */
drop function if exists my_offers();
create function my_offers()
returns table(id integer, name text, parent_offer_id integer, keyword text) language sql stable security definer set search_path=public as $$
  select o.id, o.name, o.parent_offer_id, o.keyword from offers o
  join partners p on p.user_id = auth.uid() and p.status = 'active'
  where o.status = 'active' and (o.owner_partner_id is null or o.owner_partner_id = p.id)
  order by o.id
$$;
revoke all on function my_offers() from public, anon;
grant execute on function my_offers() to authenticated;

drop function if exists my_partner();
create function my_partner()
returns table(id text, name text, company text, terms_accepted_at timestamptz, pay_terms_days integer, kw_offers text)
language sql stable security definer set search_path=public as $$
  select p.id, p.name, p.company, p.terms_accepted_at, partner_terms_days(), p.kw_offers from partners p where p.user_id = auth.uid()
$$;
grant execute on function my_partner() to authenticated;

/* A private keyword offer only works on its owner's links; a paused campaign stops its keyword offers. */
create or replace function resolve_offer_click(p_offer integer, p_partner text, p_s1 text, p_s2 text, p_s3 text, p_s4 text, p_s5 text, p_ip text, p_country text, p_ua text, p_ref text)
returns jsonb language plpgsql security definer set search_path to 'public','extensions' as $function$
declare p partners; o offers; d offer_destinations; t offers; total int; r numeric; acc int := 0; cid text; bot boolean; redir boolean;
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
  cid := 'cx' || encode(gen_random_bytes(8), 'hex');
  bot := coalesce(p_ua,'') ~* '(bot|crawl|spider|facebookexternalhit|preview|headless|curl|wget|python)';
  insert into clicks(id, partner_id, offer_id, requested_offer_id, offer_destination_id, s1,s2,s3,s4,s5, ip, country, user_agent, referer, is_bot,
                     redirected, partner_visible, partner_share_pct)
  values (cid, p.id, d.target_offer_id, o.id, d.id, p_s1,p_s2,p_s3,p_s4,p_s5, p_ip, p_country, left(p_ua,500), left(p_ref,500), bot,
          redir, case when redir then d.partner_visible else true end,
          case when redir then case when d.partner_visible then d.partner_share_pct else 0 end end);
  if d.target_offer_id is not null then
    select * into t from offers where id = d.target_offer_id;
    return jsonb_build_object('click_id', cid, 'partner_id', p.id, 'base_url', t.base_url, 'kw', coalesce(d.kw, t.default_kw), 'type', 'offer');
  end if;
  return jsonb_build_object('click_id', cid, 'partner_id', p.id, 'custom_url', d.custom_url, 'type', 'custom');
end $function$;

/* True-up: keyword offers share their parent's OfferBucks channel. */
create or replace function true_up() returns integer language plpgsql security definer set search_path to 'public' as $function$
declare n int;
begin
  with est as (
    select e.id, (c.created_at at time zone 'UTC')::date as day, coalesce(o.ob_channel_id, po.ob_channel_id)::text as ch, e.revenue,
           sum(e.revenue) over (partition by (c.created_at at time zone 'UTC')::date, coalesce(o.ob_channel_id, po.ob_channel_id)) as tot,
           count(*) over (partition by (c.created_at at time zone 'UTC')::date, coalesce(o.ob_channel_id, po.ob_channel_id)) as cnt
    from events e join clicks c on c.id = e.click_id join offers o on o.id = c.offer_id left join offers po on po.id = o.parent_offer_id
    where e.event = 'click'
  )
  update events e set final_revenue = case when est.tot > 0 then round(est.revenue * d.revenue / est.tot, 6)
                                           else round(d.revenue / est.cnt, 6) end
  from est join ob_daily d on d.day = est.day and d.campaign_id = est.ch
  where e.id = est.id and d.revenue is not null and d.day < (now() at time zone 'UTC')::date;
  get diagnostics n = row_count;
  return n;
end $function$;

/* Discrepancy + reconcile: roll keyword offers up into their campaign offer. */
create or replace function _discrepancy(p_start date, p_end date)
returns table(advertiser_id text, advertiser_name text, day date, offer_id integer, offer_name text, their_views integer, our_clicks bigint, their_paid integer, our_paid bigint, their_rev numeric, our_rev numeric, diff numeric, status text)
language sql stable security definer set search_path to 'public' as $function$
  with fo as (select o.* from offers o where o.ob_channel_id is not null),
  ro as (select o.id, coalesce(o.parent_offer_id, o.id) as root from offers o),
  th as (select d.day as dy, o.id as oid, sum(d.page_views)::int as v, sum(d.paid_clicks)::int as pc, sum(d.revenue) as r
         from ob_daily d join fo o on o.ob_channel_id::text = d.campaign_id where d.day between p_start and p_end group by 1,2),
  cl as (select (c.created_at at time zone 'UTC')::date as dy, ro.root as oid, count(*) as n from clicks c join ro on ro.id=c.offer_id join fo o on o.id=ro.root
         where not c.is_bot and c.created_at >= p_start and c.created_at < p_end + 1 group by 1,2),
  ev as (select (c.created_at at time zone 'UTC')::date as dy, ro.root as oid, count(*) as pc, sum(coalesce(e.final_revenue,e.revenue)) as r
         from events e join clicks c on c.id=e.click_id join ro on ro.id=c.offer_id join fo o on o.id=ro.root
         where e.event='click' and c.created_at >= p_start and c.created_at < p_end + 1 group by 1,2),
  k as (select dy, oid from th union select dy, oid from cl union select dy, oid from ev)
  select a.id, coalesce(a.name,'(no advertiser)'), k.dy, o.id, o.name,
    th.v, coalesce(cl.n,0), th.pc, coalesce(ev.pc,0), th.r, round(coalesce(ev.r,0),4),
    round(coalesce(ev.r,0) - coalesce(th.r,0),4),
    case when coalesce(ev.r,0) - coalesce(th.r,0) > 0.01 then 'over'
         when coalesce(th.r,0) - coalesce(ev.r,0) > 0.01 then 'under'
         when th.dy is null and coalesce(cl.n,0) > 0 then 'missing'
         else 'ok' end
  from k join offers o on o.id=k.oid left join advertisers a on a.id=o.advertiser_id
  left join th on th.dy=k.dy and th.oid=k.oid
  left join cl on cl.dy=k.dy and cl.oid=k.oid
  left join ev on ev.dy=k.dy and ev.oid=k.oid
  order by k.dy desc, o.id
$function$;

create or replace function admin_reconcile(p_start date, p_end date)
returns table(day date, offer_id integer, offer_name text, ob_page_views integer, ob_paid_clicks integer, ob_revenue numeric, our_clicks bigint, our_paid_clicks bigint, our_est_revenue numeric)
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  return query
  select d.day, o.id, o.name, d.page_views, d.paid_clicks, d.revenue,
    (select count(*) from clicks c join offers co on co.id=c.offer_id where coalesce(co.parent_offer_id,co.id)=o.id and not c.is_bot and (c.created_at at time zone 'UTC')::date=d.day),
    (select count(*) from events e join clicks c on c.id=e.click_id join offers co on co.id=c.offer_id where e.event='click' and coalesce(co.parent_offer_id,co.id)=o.id and (c.created_at at time zone 'UTC')::date=d.day),
    (select coalesce(sum(e.revenue),0) from events e join clicks c on c.id=e.click_id join offers co on co.id=c.offer_id where e.event='click' and coalesce(co.parent_offer_id,co.id)=o.id and (c.created_at at time zone 'UTC')::date=d.day)
  from ob_daily d join offers o on o.ob_channel_id::text = d.campaign_id
  where d.day between p_start and p_end order by d.day desc, o.id;
end $function$;

/* Ad-unit editor: partners pick from offers open to all plus their own keyword offers. */
create or replace function my_unit_editor(p_as text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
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
    'offers', coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name) order by o.id) from offers o where o.status='active' and (o.owner_partner_id is null or o.owner_partner_id = pid)),'[]'),
    'pages', coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'name',p.name,'headline',p.headline,'layouts',p.layouts,'layout_mode',p.layout_mode,'show_thanks',p.show_thanks,'style',p.style,
        'owned', p.partner_id is not null,
        'units', coalesce((select jsonb_agg(jsonb_build_object('slot',u.slot,'mode',u.mode,
            'ads', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'offer_id',a.offer_id,'title',a.title,'subtitle',a.subtitle,'icon',a.icon,'kw',a.kw,'weight',a.weight,'auto_share',a.auto_share,'status',a.status) order by a.id)
                             from unit_ads a where a.unit_id=u.id and a.status <> 'archived'),'[]')) order by u.slot)
          from ad_units u where u.page_id=p.id),'[]')) order by p.id)
      from ad_pages p where p.status='active' and (p.partner_id is null or p.partner_id = pid)),'[]'),
    'drafts', coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'page_id',d.page_id,'payload',d.payload,'status',d.status,'admin_note',d.admin_note,'submitted_at',d.submitted_at,'reviewed_at',d.reviewed_at,'updated_at',d.updated_at) order by d.id desc)
      from (select distinct on (coalesce(page_id,-id)) * from unit_drafts where partner_id = pid and status <> 'withdrawn' order by coalesce(page_id,-id), id desc) d),'[]')
  );
end $function$;

/* Email alerts: new request -> admins (one-tap approve); instant offer -> admins FYI; reviewed -> partner. */
create or replace function _kw_request_alert() returns trigger language plpgsql security definer set search_path=public as $$
declare sec text; ev text;
begin
  if tg_op = 'INSERT' then ev := case when new.instant then 'instant' else new.status end;
  elsif old.status is distinct from new.status and new.status in ('approved','rejected') then ev := new.status;
  else return new; end if;
  select value into sec from app_secrets where key='kw_alert_hook_secret';
  perform net.http_post(
    url := 'https://hobdvsauyrtekgsyzlvm.supabase.co/functions/v1/kw-alerts',
    headers := jsonb_build_object('content-type','application/json','x-hook-secret',sec),
    body := jsonb_build_object('request_id', new.id, 'event', ev));
  return new;
end $$;
drop trigger if exists kw_request_alert on keyword_requests;
create trigger kw_request_alert after insert or update on keyword_requests for each row execute function _kw_request_alert();
