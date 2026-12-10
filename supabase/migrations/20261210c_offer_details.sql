-- New offers can be created in the admin with their full details.
-- ob_campaign_id was OfferBucks-only; new advertisers may not have one.
alter table offers alter column ob_campaign_id drop not null;
alter table offers
  add column if not exists category text,
  add column if not exists description text,
  add column if not exists payout_type text,        -- rev share, CPC, CPL, CPA, CPS, other
  add column if not exists payout text,             -- e.g. "75% rev share", "$0.30 per click", "$25 per lead"
  add column if not exists geos text,               -- e.g. "US"
  add column if not exists devices text,            -- e.g. "All", "Mobile only"
  add column if not exists traffic_allowed text,
  add column if not exists traffic_not_allowed text,
  add column if not exists caps text,
  add column if not exists landing_preview_url text,
  add column if not exists adv_offer_id text,       -- the advertiser's own ID for this offer
  add column if not exists notes text,
  add column if not exists created_by uuid;

-- Next free offer ID (101, 102, ...) so admins never pick one by hand.
create or replace function next_offer_id() returns int language sql stable security definer set search_path = public as
$$ select greatest(coalesce(max(id), 100) + 1, 101) from offers $$;
revoke all on function next_offer_id() from public, anon;
grant execute on function next_offer_id() to authenticated;
