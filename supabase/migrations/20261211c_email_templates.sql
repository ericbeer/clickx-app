-- Saved messages: pick one from a dropdown when emailing or messaging a partner, then edit and send.
-- Placeholders filled in the admin: {first_name} {name} {company} {partner_id} {email} {payout_method} {links} {portal}
-- {link} (emails only) becomes the one-time "Sign in to your portal" button. [BRACKETS] must be filled in before sending.
create table if not exists email_templates (
  id bigserial primary key,
  name text not null,
  topic text,
  subject text not null,
  body text not null,
  sort integer not null default 100,
  active boolean not null default true,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table email_templates enable row level security;
drop policy if exists admin_all on email_templates;
create policy admin_all on email_templates for all using (is_admin()) with check (is_admin());
drop policy if exists mgr_read on email_templates;
create policy mgr_read on email_templates for select using (is_manager());

insert into email_templates(name, topic, subject, body, sort)
select * from (values
 ('Sign-in invite', 'Other', 'Your Intent Calls partner portal is ready',
  E'Hi {first_name},\n\nYou''re set up in the Intent Calls Partner Network. Tap the button below to sign in. No password needed.\n\n{link}\n\nInside you''ll find your tracking links, creatives, ad units and earnings. The first time you sign in you''ll accept the partner agreement.\n\nHow it works: https://intentcalls.com/partners/guide.html\n\nQuestions? Just reply to this email.\n\nThe Intent Calls team', 10),
 ('New offer available', 'New offers', 'New offer ready to run: [OFFER NAME]',
  E'Hi {first_name},\n\nWe just added a new offer for you: [OFFER NAME]. It''s live now and your tracking link is ready.\n\nYour links:\n{links}\n\nSend us the traffic sources you plan to use and we''ll make sure you''re set up to scale.\n\nThe Intent Calls team', 20),
 ('Keyword approved', 'New offers', 'Approved: "[KEYWORD]" is rotating on your link',
  E'Hi {first_name},\n\nGood news: your keyword "[KEYWORD]" is approved and now rotating on your link for [OFFER NAME]. Your link doesn''t change.\n\nYour links:\n{links}\n\nThe Intent Calls team', 30),
 ('Payment sent', 'Payments', 'Your Intent Calls payment is on the way',
  E'Hi {first_name},\n\nWe sent your payment of $[AMOUNT] for [PERIOD] by {payout_method}. It usually arrives within [DAYS] business days.\n\nYou can see the details under My earnings in your portal: {portal}\n\nThanks for the traffic. Let''s keep it growing.\n\nThe Intent Calls team', 40),
 ('Traffic quality warning', 'Tracking / links', 'Quick check on your traffic quality',
  E'Hi {first_name},\n\nWe''re seeing traffic on [OFFER NAME] that converts far [ABOVE OR BELOW] normal since [DATE]. Advertisers don''t pay for invalid or misleading traffic, so we want to sort it out with you before it affects your payout.\n\nCan you tell us which sources and placements you''re running (s1 / s2 values help)? Screenshots of the ads are perfect.\n\nThe Intent Calls team', 50),
 ('Follow-up / check-in', 'Question', 'Checking in',
  E'Hi {first_name},\n\nJust checking in. How is traffic going on your offers? If anything is getting in the way (links, creatives, approvals, payouts), reply here and we''ll handle it.\n\nYour links:\n{links}\n\nThe Intent Calls team', 60)
) v(name, topic, subject, body, sort)
where not exists (select 1 from email_templates);
