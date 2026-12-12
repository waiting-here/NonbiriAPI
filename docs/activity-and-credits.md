# How many people use the site, and where do credits go?

Administrators can answer these questions from **Active users** and **Credit
economy audit**. Both pages are read-only. Use the same site dates when
comparing them. The first page counts accounts. The second measures amounts.

## How many people played a game?

1. In **Active users**, choose the period and **Any game**. A player who used
   three games counts once. Adding the three game totals would count that
   player three times.
2. Compare daily, weekly and monthly counts. These cover one, seven and thirty
   site days ending on the selected last day. The range total covers the
   dates you chose. Each number counts distinct accounts again for its own
   window. Today's numbers will change until the site day ends.
3. Switch the chart to weeks or months to see calendar intervals. Weeks
   start on Monday. The first and last intervals stop at your selected dates.
   Inspect a point with the pointer, arrow keys or the table below the chart.
4. Open the breakdown to compare groups or individual activities. The
   matching column counts people who also satisfy the current filter.
   Someone who used both a game and the API can appear in both rows.

The default includes successful use such as an API call, saving a connection,
checking in, claiming a benefit or playing a game. Turn on the login option to
include people whose only qualifying action was signing in. A background poll,
automatic income, a failed call or a replay of a completed action adds no
participation. A login can still count for the separate inactivity policy.

## Did players also use the API?

Open the custom filter. Add games to the first group. Add a second group with
both personal and charity API use. To leave out anyone who used the card draw,
select it in the exclusion group.

A person must do **at least one thing in each group** and **none of the
excluded things** during the interval being measured. A person who played on
Monday and made a personal API call on Friday qualifies for that week. They
do not qualify on either day alone. The daily chart can therefore be zero
even when the weekly number is positive.

Collection starts with the first eligible action after the site time zone is
set. Earlier days have no observations. An incompletely observed week or month
can look smaller than the next one. Check coverage before interpreting a change.

- The range total includes people who have since deleted their account.
  The share of registered accounts uses only accounts that still exist.
  Administrator accounts are outside both counts.
- The site keeps the day and types of activities for 400 site days including
  today. An account export includes the owner's dates and categories. Deletion
  breaks the link to that account and leaves the old counts in place. Returning
  with a new account starts a new history.
- There is no list of participants or per-person activity search on this page.
  Online presence and time spent are not measured.

## How often did inactivity cleanup run?

The cleanup chart and totals always cover the **whole site** for the selected
dates. A game filter cannot identify which players were affected. A deduction
run can remove zero credits, for instance when the remaining balance has
reached its floor. One person can trigger several runs.

The number currently under protective restriction is a snapshot. The other
figures describe the selected period. After the system removes account links
from older execution records, it cannot reliably count distinct affected
accounts. The page still reports executions and amounts. To inspect deductions,
follow the link for general or game credits. Check policy settings separately
before assuming a change in activity caused a change in cleanup.

## Are balances growing faster than people spend?

Start with one asset over two comparable complete periods. Keep general
credits, game credits, sketch paper and brushes separate. For each asset,
compare the change in user wallets with the change in total supply.

| Question | What to look at |
| --- | --- |
| How much entered or left user wallets? | Check wallet change. A refund or a released hold can raise a wallet balance without issuing any credits. |
| Did the site create more than it retired? | Check net issuance. An internal transfer moves value between accounts or pools without changing total supply. |
| Who holds the credits now? | Check the number of wallets above zero and the amount at or below which half of them sit. With 100 or more positive wallets, look at the share held by the largest 1%. These figures describe the present even when you select a past period. |
| What changed? | Inspect the trend, then open a contributing activity and its operations. Check related legs of an exchange, fee or refund before drawing conclusions. |

For example, granting 100 new credits increases supply by 100. Moving 60 of
those credits into a pool reduces the user's wallet by 60 while leaving supply
unchanged. Retiring 20 from the pool leaves 80 in circulation. The wallet has
40 and the pool has 40. Using the change in the user's wallet alone would
miss half the supply.

If net issuance stays high for several periods, check which rewards grew and
whether more people participated. Compare issuance with active account counts
for the **same dates**. For example, if both double, issuance per active
account has stayed level. That ratio describes how fast supply grew per active
account. It cannot tell you how much a typical player received. Current
balances include suspended accounts, and a credit can also sit in a pool or
be reserved for a pending operation.

A Blue Whale honor is a useful check. Claiming one adds 10 to donation credit.
It issues no general or game credits, so the two wallets and their income
totals stay unchanged.

Operation details cover the last 30 days. Older periods use retained totals
and may expand to full site hours. Check the displayed dates and coverage
warnings. A missing opening balance means the available history cannot
establish it. Neither page adjusts balances or reward settings.

For request parameters and response fields, see the
[API contract](api-contract.md#12-economy-and-inactivity-administration).
For retention and deletion, see the [data lifecycle](data-lifecycle-checklist.md).
