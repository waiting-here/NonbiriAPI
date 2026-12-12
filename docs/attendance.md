# Attendance activities

Open **Activities** and check in on each event card. A check-in counts for
that event alone. If two events overlap, you can check in once on each card
today. You need no ticket, and rewards arrive as soon as you reach a milestone.

## What happens if I miss a day?

Suppose the first reward is on day 3. You check in on Monday and Tuesday,
miss Wednesday and return on Thursday.

| Counting rule | Progress on Thursday | First chance to get the reward |
| --- | --- | --- |
| Cumulative | 3 days | Thursday |
| Consecutive | 1 day | Saturday, if you also check in on Friday and Saturday |

Missing a day breaks the current streak. You keep your best streak and
rewards. Each milestone pays once, even if you build the same streak again.
Only the days listed in the schedule grant rewards. When you collect the
last reward, the card stays complete until the event ends.

## What happens if a check-in fails?

If the connection drops, retry the same check-in. The server looks up the
original site date and request key. If it already recorded the check-in,
you get that day's receipt and your current progress. Retrying yesterday's
request does not use today's check-in. An ended event accepts no new days.

Progress, the check-in and every item in the reward bundle commit together.
If one item fails, the whole check-in rolls back. Unique records for each
account, period and date prevent double counting. A separate record for
each account, period and milestone prevents a double grant. Bundles follow
the [shared reward rules](rewards.md) for assets, quantities, duplicates
and capacity.

## Calendar and editing

In activity management, set a future start date and choose cumulative or
consecutive days. Schedule enough dates for the last milestone. A day-7
reward needs at least seven calendar days, counting both the start date
and the end date.

Creating a period freezes the site's fixed UTC offset. The period opens at
00:00 on the start date and closes at 00:00 on the day after the end date.
The schedule must start after the site date on which you create it or edit
the rules.

Before the start, administrators can edit the whole period using its current
revision. Publish it before it starts. Once it starts, only its title,
description, cover and featured milestones can change. These edits preserve
all check-ins and awards. Dates, counting rule, publication state and reward
definitions stay locked.

## Covers and featured rewards

Select any number of reward days to feature. Players see the full schedule
for a single activity. When several activities share the page, long schedules
show featured rewards and the next milestone first. Each card can expand to
show every reward in day order.

Each tier accepts an optional `featured` boolean. An optional period `cover`
has a `kind` of `pool`, `collection` or `external`, a `value` (pool-cover ID,
collection theme ID or external HTTPS image URL), and a `fit` of `cover`
(fill and crop) or `contain` (show the entire image). Omitting the cover uses
the original illustration. The editor previews the selected fit. The browser
loads external covers anonymously, without a referrer, and shows the default
illustration if the host cannot supply a cross-origin image. Built-in artwork
uses the site's existing content rating controls.

Limits are 80 title characters, 2,000 description characters, 3,660 calendar
days, 366 distinct milestones, 32 reward items per milestone and 1,024 items
across a period. Milestones are sorted by day by the server. Activity admission
continues to enforce current account authorization, maintenance and the global
activities switch. There is no background sign-in or reward-grant timer.

## API and storage

`GET /api/attendance` and `GET /admin/api/attendance` accept bounded `page` and
`page_size` parameters. The administrator list defaults to periods that have
not ended, including future periods. Use `status=ended` for history or
`status=active` for the default view. User results contain unexpired published periods, the authoritative
site date, progress, reward receipts and current sign-in availability.
A period with all its rewards delivered reports `rewards_complete: true` and
`can_sign_in: false`.

`GET /api/attendance/entry` returns `enabled`, `signable_count`, `first_title`,
`site_date` and `timezone_offset_minutes` for the signed-in user. The home page
uses the count for its reminder and refreshes at the next site midnight.
An ended period leaves the user list. Replaying an existing sign-in key still
returns its original receipt without awarding the reward again.

`POST /api/attendance/{id}/sign-in` requires an `Idempotency-Key` and the server
date as `{ "site_date": "YYYY-MM-DD" }`. Its receipt includes the original
date, automatic `awards` and a fresh `period` projection. A request for a new
sign-in in a completed active period returns HTTP 409 `conflict`. Administrator
creation uses `POST /admin/api/attendance`. Updates use `PUT /admin/api/attendance/{id}`
with an `expected_revision`. Both use idempotency and management audit records.

Attendance uses `attendance_periods`, `attendance_tiers`, `attendance_progress`,
`attendance_sign_ins` and `attendance_awards`. Daily facts and awards remain
for the lifetime of the account, including ended periods. The account export
includes the owner's period descriptions, progress, sign-in dates and reward
receipts, bounded by the existing export size and collection limits. Deleting
the account removes its progress, dates, awards and retry records in one
transaction. The creator link on shared period definitions becomes null. Internal retry
hashes and other participants are excluded from export.
