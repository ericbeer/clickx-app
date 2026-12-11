-- Invite message templates: pick one from a dropdown in the invite box, edit it, save changes or save as new.
-- Placeholders filled in when a template is picked:
--   {first_name} {name} {company}  -> the person being invited
--   {my_name}                       -> the team member sending it (signs as them)
--   {link}                          -> the "Sign in to your portal" button (required)
--   {guide}                         -> "How it works" link (word, not a raw URL)
create table if not exists email_templates (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'invite' check (kind in ('invite','team_invite')),
  name text not null,
  subject text not null,
  body text not null,
  is_default boolean not null default false,
  sort int not null default 100,
  archived boolean not null default false,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table email_templates enable row level security;
drop policy if exists et_read on email_templates;
create policy et_read on email_templates for select to authenticated using (is_admin() or is_manager());
drop policy if exists et_write on email_templates;
create policy et_write on email_templates for all to authenticated using (is_admin()) with check (is_admin());

-- one default per kind
create unique index if not exists email_templates_one_default on email_templates(kind) where is_default and not archived;

insert into email_templates (kind,name,subject,body,is_default,sort,created_by) values
('invite','Partner invite: full (RSoC search feed)','Invitation: partner with us on our search feed network',
$$Hi {first_name},

I'd like to invite you to partner with us. We run a search feed network (RSoC) that you can send traffic to.

How it works:
1. You drive traffic to our content pages.
2. Visitors click a search topic that opens a Google search feed.
3. You get paid on a CPC for every paid click.

Your account is already set up. Click below to log in, no password needed:

{link}

Inside you'll see your tracking links, ad units and earnings. The first time you log in you'll accept the partner agreement. See {guide}.

You'll have a dedicated account manager. If you have any questions, log in. If you'd like to speak with us, just reply to this email.

Looking forward to working together.

{my_name}
Intent Calls Partner Network$$,true,10,'eric@performancemarketer.io'),
('invite','Partner invite: short','Your Intent Calls partner account is ready',
$$Hi {first_name},

I'm inviting you to partner with us on our RSoC search feed network. You send traffic to our content pages, visitors click through to Google search feeds, and you get paid on a CPC.

Your account is ready:

{link}

You'll have a dedicated account manager. Questions? Log in, or reply here to talk.

{my_name}
Intent Calls Partner Network$$,false,20,'eric@performancemarketer.io'),
('invite','Partner invite: personal','{my_name}: would love to have you as a partner',
$$Hi {first_name},

I've set up a partner account for you on our search feed network. We've built content pages that click out to Google search feeds (RSoC), and partners earn on a CPC for the traffic they send. I'd love to have {company} on board.

{link}

You'll get your own account manager, and you can reply anytime if you'd like to speak with me.

{my_name}$$,false,30,'eric@performancemarketer.io'),
('invite','Portal access only (original)','Your Intent Calls partner portal is ready',
$$Hi {first_name},

You're set up in the Intent Calls Partner Network. Tap the button below to sign in. No password needed.

{link}

Inside you'll find your tracking links, creatives, ad units and earnings. The first time you sign in you'll accept the partner agreement. See {guide}.

Questions? Just reply to this email.

{my_name}
Intent Calls Partner Network$$,false,40,'eric@performancemarketer.io'),
('team_invite','Team invite','You''ve been added to the Intent Calls partner admin',
$$Hi {first_name},

You've been added to the Intent Calls Partner Network team. Tap the button below to sign in. No password needed.

{link}

Questions? Just reply to this email.

{my_name}
Intent Calls Partner Network$$,true,10,'eric@performancemarketer.io');
