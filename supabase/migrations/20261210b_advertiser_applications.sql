-- Advertiser sign-up: intentcalls.com/advertisers/ -> advertiser_applications -> admin approves -> advertisers row.
-- New applications email the admins via functions/advertiser-alert (called by trigger through pg_net).

alter table advertisers add column if not exists pay_models text[], add column if not exists vertical text,
  add column if not exists profile jsonb;  -- everything the advertiser told us at sign-up

create table if not exists advertiser_applications (
  id bigserial primary key,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  contact_name text not null, title text, email text not null, phone text,
  company text not null, website text,
  address1 text, address2 text, city text, state text, zip text, country text,
  vertical text, description text,
  pay_models text[],
  details jsonb not null default '{}'::jsonb,
  agreed_terms_at timestamptz, ip text, user_agent text,
  advertiser_id text references advertisers(id) on delete set null,
  reviewed_by text, reviewed_at timestamptz
);
alter table advertiser_applications enable row level security;
drop policy if exists admin_all on advertiser_applications;
create policy admin_all on advertiser_applications for all using (is_admin()) with check (is_admin());
drop policy if exists mgr_read on advertiser_applications;
create policy mgr_read on advertiser_applications for select using (is_manager());
drop trigger if exists audit_advertiser_applications on advertiser_applications;
create trigger audit_advertiser_applications after insert or update or delete on advertiser_applications for each row execute function audit_row();

create or replace function submit_advertiser_application(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare em text := lower(trim(p->>'email')); t text;
  allowed text[] := array['CPL','CPA','CPC','CPCall','RevShare','CPM'];
  pm text[];
begin
  if coalesce(p->>'hp','') <> '' then return 'ok'; end if;  -- bot honeypot
  if coalesce(trim(p->>'contact_name'),'') = '' or coalesce(trim(p->>'company'),'') = ''
     or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Your name, company and a valid email are required'; end if;
  select array_agg(distinct x) into pm from jsonb_array_elements_text(coalesce(p->'pay_models','[]'::jsonb)) x where x = any(allowed);
  if pm is null then raise exception 'Choose at least one way you pay (lead, sale, click…)'; end if;
  if coalesce((p->>'agree')::boolean,false) is not true then raise exception 'Please agree to the Terms and Privacy Policy'; end if;
  if exists (select 1 from advertiser_applications where email = em and created_at > now() - interval '1 day') then return 'ok'; end if;
  if (select count(*) from advertiser_applications where created_at > now() - interval '1 hour') > 30 then raise exception 'Too many sign-ups right now, please try later'; end if;
  -- keep every answer (trimmed, size-capped) in details
  select coalesce(jsonb_object_agg(k, case when jsonb_typeof(v)='string' then to_jsonb(left(trim(v#>>'{}'),2000)) else v end),'{}'::jsonb)
    into p from jsonb_each(p - 'hp' - 'agree') as e(k,v);
  if length(p::text) > 30000 then raise exception 'Too much text, please shorten your answers'; end if;
  insert into advertiser_applications(contact_name,title,email,phone,company,website,address1,address2,city,state,zip,country,vertical,description,pay_models,details,agreed_terms_at,ip,user_agent)
  values (left(p->>'contact_name',120), left(nullif(p->>'title',''),120), em, left(nullif(p->>'phone',''),60), left(p->>'company',160),
          left(nullif(p->>'website',''),300), left(nullif(p->>'address1',''),200), left(nullif(p->>'address2',''),120), left(nullif(p->>'city',''),100),
          left(nullif(p->>'state',''),60), left(nullif(p->>'zip',''),20), left(nullif(p->>'country',''),60), left(nullif(p->>'vertical',''),120),
          left(nullif(p->>'description',''),2000), pm, p, now(),
          left(current_setting('request.headers',true)::jsonb->>'x-forwarded-for',100), left(current_setting('request.headers',true)::jsonb->>'user-agent',300));
  return 'ok';
end $$;
revoke all on function submit_advertiser_application(jsonb) from public;
grant execute on function submit_advertiser_application(jsonb) to anon, authenticated;

create or replace function approve_advertiser_application(p_app bigint) returns text
language plpgsql security definer set search_path = public as $$
declare a advertiser_applications; nid text;
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  select * into a from advertiser_applications where id = p_app for update;
  if a.id is null or a.status <> 'pending' then raise exception 'Sign-up not pending'; end if;
  select 'A' || lpad((coalesce(max((substring(id from '^A(\d+)$'))::int),0)+1)::text, 3, '0') into nid from advertisers;
  insert into advertisers(id,name,company,contact_name,contact_email,phone,website,address1,address2,city,state,zip,country,
                          payment_terms,status,pay_models,vertical,profile,notes)
  values (nid, a.company, a.company, a.contact_name, coalesce(nullif(a.details->>'billing_email',''),a.email),
          concat_ws(' · ', a.phone, nullif(a.details->>'billing_phone','')), a.website, a.address1, a.address2, a.city, a.state, a.zip, a.country,
          nullif(a.details->>'payment_terms',''), 'active', a.pay_models, a.vertical, a.details || jsonb_build_object('application_id',a.id,'applied_at',a.created_at),
          left(a.description,500));
  update advertiser_applications set status='approved', advertiser_id=nid, reviewed_by=my_email(), reviewed_at=now() where id=a.id;
  return nid;
end $$;
revoke all on function approve_advertiser_application(bigint) from public;
grant execute on function approve_advertiser_application(bigint) to authenticated;

-- email the admins about each new sign-up
create or replace function _advertiser_app_alert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_get('https://hobdvsauyrtekgsyzlvm.supabase.co/functions/v1/advertiser-alert?id=' || new.id
                       || '&t=' || (select value->>0 from settings where key='cron_token'));
  return new;
end $$;
drop trigger if exists advertiser_app_alert on advertiser_applications;
create trigger advertiser_app_alert after insert on advertiser_applications for each row execute function _advertiser_app_alert();
