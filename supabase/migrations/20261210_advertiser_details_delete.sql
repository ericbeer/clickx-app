-- Applied live 2026-12-10: advertiser details + private contracts bucket + safe delete RPCs
alter table advertisers add column if not exists contact_name text, add column if not exists phone text,
  add column if not exists address1 text, add column if not exists address2 text, add column if not exists city text,
  add column if not exists state text, add column if not exists zip text, add column if not exists country text,
  add column if not exists website text, add column if not exists notes text,
  add column if not exists contracts jsonb not null default '[]'::jsonb;
insert into storage.buckets (id,name,public) values ('advertiser-contracts','advertiser-contracts',false) on conflict (id) do nothing;
create policy adv_contracts_admin_read on storage.objects for select using (bucket_id='advertiser-contracts' and is_admin());
create policy adv_contracts_admin_ins on storage.objects for insert with check (bucket_id='advertiser-contracts' and is_admin());
create policy adv_contracts_admin_del on storage.objects for delete using (bucket_id='advertiser-contracts' and is_admin());
-- delete_advertiser(p_id): admin only; refuses if any offer uses the advertiser.
-- delete_partner(p_id): admin only; refuses if the partner has any clicks; clears links, ad pages, unit drafts.

-- Applied live 2026-12-10 (later):
-- ad_pages.style jsonb (accent,bg,text,size,radius,ty_title,ty_text) cleaned by _unit_style(); partner drafts carry style through _unit_clean/_unit_review/my_unit_editor
-- team.perms jsonb: which portal pages an account manager sees (null = all); team_self_read policy
-- _discrepancy / admin_discrepancy: our revenue vs advertiser reports (status over/under/missing/ok)
-- discrepancy_alerts table + take_discrepancy_alerts(); cron 'discrepancy-check-hourly' (:15) calls functions/discrepancy-alerts which emails admins
-- sent_emails: every email we send (who, when, to, subject, body; live sign-in links never stored)
-- portal_messages: two-way partner <-> team messages (also emailed); mark_messages_read(); functions send-email, message, trace
-- ad_pages.category (industry) default 'General'
-- keyword_research table + offer_value(p_days) RPC (Keyword research page)
-- set_research_login / research_status RPCs; keyword_research.cpc; function kw-research (DataForSEO keywords_for_keywords)
