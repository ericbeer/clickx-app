# Ad Units in Intent Calls — Build Plan

**Goal:** Thank-you-page ad units (topic tiles) managed entirely inside the Intent Calls admin (intentcalls.com/partners). Each unit gets its own rotation, its own numbers and an auto-optimizer.

Design reference: the 6 layouts (A–F) on the "Thank-You Topic Units" canvas.

---

## At a glance

| Piece | Where it lives | What it does |
|---|---|---|
| **Ad Units tab** | Intent Calls admin (new tab) | Create pages, units 1–6, add ads and set rotation |
| **Unit Report tab** | Intent Calls admin (new tab) | Impressions, clicks, clicks per 1,000, earnings per click, revenue per thousand, per unit and per ad |
| **Embed snippet** | One line on any thank-you page | Draws the units, logs impressions and views |
| **Serve function** | Supabase edge function | Picks which ad shows in each unit (manual weights or auto) |
| **Click link** | Existing `go.clickxtech.com/{offer}/{partner}` | Adds unit and ad sub IDs, then redirects as today |
| **Revenue match** | Existing OfferBucks pull | Credits revenue back to unit and ad by sub ID |
| **Auto-optimize** | Nightly job and serve function | Moves traffic to the ads and units with the highest revenue per thousand |

---

## 1. How a visit flows

```
Thank-you page loads
  → snippet calls serve-units?page=TY-01&pid=45
  → returns 6 ads (one per unit) + an impression ID       [impression logged per unit]
  → unit scrolls into view                                [view logged]
  → visitor taps Unit 3
  → go.clickxtech.com/123/45?s1=u3&s2=TY-01&s3=ad88&s4={imp}   [click logged]
  → existing offer redirect → feed article
  → OfferBucks reports revenue by sub ID → credited to Unit 3 / ad 88
```

`s1` is already the "placement" slot in our creative links, so this fits the current link format and needs no new domain.

---

## 2. The numbers (per unit, per ad, per page)

| Metric | Formula |
|---|---|
| Clicks per 1,000 | clicks ÷ impressions × 1,000 |
| Earnings per click | revenue ÷ clicks |
| **Revenue per thousand** | revenue ÷ impressions × 1,000 = clicks per 1,000 × earnings per click |
| Page revenue per thousand | all units' revenue ÷ page views × 1,000 |

- Both **served** impressions and **viewed** impressions are counted. Lower units (5–6) get fewer real views, so they are ranked on viewed impressions.
- The admin view shows **gross / partner / ours** earnings per click, the same as the main report. Partners only ever see their payout numbers.
- Winning numbers show in green. Red is used only for negatives.

### Report layout (Unit Report tab)

| Unit | Viewed impr. | Clicks | Clicks /1,000 | EPC gross | EPC partner | EPC ours | RPM |
|---|---|---|---|---|---|---|---|
| 1 ▸ | | | | | | | |
| … | | | | | | | |
| **Page total** | | | | | | | |

- Pressing ▸ opens that unit's ads in place (same columns, per ad), so you never leave the page.
- Filters: date range (the existing bar), page, layout (A–F), partner, offer.

---

## 3. Rotation and auto-optimize

**Per unit, choose a mode:**

- **Manual:** set weights per ad (e.g. 50 / 30 / 20). They must add up to 100.
- **Auto:**
  1. **Learn:** every new ad gets at least **1,000 viewed impressions** at an even split.
  2. **Exploit:** **80%** of traffic goes to the ad with the best revenue per thousand.
  3. **Explore:** **20%** is shared across the others, so a late winner can still surface.
  4. **Pause:** an ad that sits below **50%** of the unit's best revenue per thousand after **5,000** viewed impressions is paused automatically. The pause is logged in Activity.

**The revenue delay is handled:** feed revenue posts late. Same-day decisions use **estimated** revenue (clicks × that offer's 7-day earnings per click). When the real revenue lands, the job re-ranks.

**Page level:** layouts A–F can be rotated against each other in the same Manual/Auto way, scored on page revenue per thousand.

All thresholds (1,000 / 80-20 / 50% / 5,000) are settings in the admin, not hard-coded.

---

## 3b. Keywords per ad (feed `kw=`)

The feed builds its search block from `kw=` on the campaign URL: a comma list, with spaces written as `+`. Leaving it out falls back to the feed's default keywords.

- **Every ad in a unit carries its own keywords.** The Roof tile sends `kw=roof+replacement+cost,metal+roof+prices,...`, so what the visitor tapped matches the search block they land on.
- **Same topic, different keywords = a separate ad.** Rotation and auto-optimize then test keyword sets against each other, and the report shows revenue per thousand per keyword set.
- **Guardrails, built into the save button:**
  - formats spaces and commas automatically (Offers & links already does this)
  - blocks the word "free" and other strike words (list editable in settings)
  - caps each set at 5 keywords
  - never touches `utm_source`, `channelid` or `adcreative`
- **Dead keyword alert:** some keyword sets suppress the search block. If a keyword set gets clicks but its feed paid clicks stay near zero after 200 clicks, it's flagged in Quality and auto-paused. The exact link is saved so it can be sent to the feed.

---

## 3c. Hosted pages (no embed needed)

Partners who don't have a thank-you page get a **hosted link** to a page we run, like the topicsbuzz "choices" page.

- **Link format (Everflow-style):** `https://{hosted domain}/{page ID}/{partner ID}?s1=…&s5=`
- **Same page record:** a hosted page is an `ad_pages` row with `hosted = true`. It has the same units 1–6, rotation, keywords, report and auto-optimize as an embedded page.
- **No thank-you header on hosted pages:** visitors from cold traffic didn't submit anything, so the page opens on "What are you looking for?" and the "You're all set" header is dropped. Sponsored label, privacy and contact links stay.
- **Partner sees:** a "Hosted link" button on My links that copies their link, plus the same per-unit payout report.
- **Domain:** a neutral consumer-facing domain or subdomain (TBD with Eric; any DNS change needs his OK first). The page is static HTML in this GitHub repo and is served by the same `serve-units` function.
- **Traffic rules:** partners must declare the source for hosted links (email, push, native, social). Same scrub and quality alerts as offer links.

Add `hosted boolean default false` to `ad_pages`.

---

## 4. Data (new Supabase tables)

```sql
-- a thank-you page that carries units
create table ad_pages (
  id text primary key,              -- e.g. 'TY-01'
  name text not null,
  partner_id int references partners(id),   -- null = Intent Calls' own page
  layout text default 'A',          -- A–F, or 'rotate'
  layout_mode text default 'manual',-- manual | auto
  status text default 'active',
  created_at timestamptz default now()
);

-- unit slots 1–6 on a page
create table ad_units (
  id bigserial primary key,
  page_id text references ad_pages(id),
  slot int not null check (slot between 1 and 12),
  mode text default 'manual',       -- manual | auto
  unique (page_id, slot)
);

-- the ads that rotate inside a unit
create table unit_ads (
  id bigserial primary key,
  unit_id bigint references ad_units(id),
  offer_id int references offers(id),
  title text not null,              -- "Roof Replacement"
  subtitle text,                    -- "Compare options & costs"
  icon text,                        -- roof | car | book | pulse | spark | shield | custom url
  color text,
  kw text,                          -- feed keywords sent as &kw= (comma list, spaces as +)
  weight int default 0,             -- manual split %
  auto_share numeric,               -- set by optimizer
  status text default 'active',     -- active | paused | auto_paused | archived
  created_at timestamptz default now()
);

-- raw events (partition by day)
create table unit_events (
  id bigserial,
  ts timestamptz default now(),
  imp_id uuid,                      -- one per page load
  page_id text, unit_id bigint, ad_id bigint,
  partner_id int, layout text,
  kind text,                        -- served | viewed | click
  referrer text, ua_hash text, ip_hash text
);

-- nightly / hourly rollup the report reads
create table unit_daily (
  day date, page_id text, unit_id bigint, ad_id bigint, partner_id int, layout text,
  served int, viewed int, clicks int,
  revenue_gross numeric, revenue_partner numeric, revenue_est numeric,
  primary key (day, page_id, unit_id, ad_id, partner_id, layout)
);
```

New RPCs: `unit_report(p_start, p_end, p_page)`, `unit_report_partner(...)` (payout-only numbers), `run_unit_optimizer()`.

---

## 5. Build order

| # | Step | Done when |
|---|---|---|
| 1 | Tables + RLS (admins/managers full, partners own pages only) | Migration applied |
| 2 | **Ad Units tab**: pages → units → ads, weights, Manual/Auto toggle | Can set up TY-01 with 6 units |
| 3 | `serve-units` edge function + embed snippet (layouts A–F) | Units render on a test page, served + viewed logged |
| 4 | Click link adds `s1=u{slot}&s2={page}&s3={ad}&s4={imp}`, logs click | Clicks show per unit |
| 5 | Revenue match from OfferBucks by sub ID → `unit_daily` | Revenue shows per unit and ad |
| 6 | **Unit Report tab** with expandable rows | Clicks per 1,000 / EPC / RPM per unit |
| 7 | Auto-optimizer (hourly job + serve weights) | Traffic shifts on a test page |
| 8 | Partner view (their pages, payout numbers only) | Partner sees their unit earnings |
| 9 | Jimmy tests end to end | Signed off |

---

## 5b. Revenue granularity (confirmed with the feed, Dec 8)

The feed's final revenue is reported per **channel only**. Per-click revenue comes from the real-time **postbacks** (estimated revenue by `click_id`), which Intent Calls already stores in `events` and trues up to the final daily channel number. Unit and ad revenue = postback revenue on the clicks tagged to that unit/ad. If exact per-placement finals are ever needed, the feed can open separate channels (e.g. one for embed, one for hosted).

## 6. To confirm before building

- **OfferBucks sub-ID reporting:** does the feed report revenue back by `s1`–`s4`? If it only reports by offer or channel, unit revenue is split by click share and labeled "estimated" in the report.
- **Redirect code location:** the `go.clickxtech.com` redirect handler is not in this repo. The unit/ad sub IDs and click logging get added wherever it runs.
- **Partners:** v1 covers Intent Calls' own thank-you pages. Partner-owned pages (step 8) follow the same payout-only rules as the rest of the platform.
- **Compliance:** every unit carries "Sponsored" / "Ads" labeling plus privacy and contact links (built into layouts A–F).
