# How many people use the site, and where do credits go?

On the admin site, open **Active users** and **Credit economy audit**.
Both pages are read-only. Use the same site dates when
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

Start in **Credit economy audit**. Choose two complete periods of the same
length. Check **change in circulation** for general credits and game credits
separately. A positive number means people and prize pools hold more credits
than they did at the start. Look at **Channels** to find out why.

Suppose someone spends 100 general credits on an API call. The platform keeps
20% and retires the rest. The wallet loses 100 and circulation falls by 100.
When the batch runs, supply falls by 80. Charging the wallet or reducing
circulation again would count the same spending twice.

| Question | What to look at |
| --- | --- |
| How much did users receive and spend? | Wallet flows. A temporary hold lowers a wallet balance. Releasing it raises the balance. Neither changes circulation. |
| How much can still reach users? | Circulation includes net user balances, outstanding holds and pools that can pay out. Moving 50 general credits from platform holdings to the award fund adds 50 to circulation. Paying those 50 from the fund to a user moves them within circulation. |
| Did the site create more than it retired? | Net issuance. Issuing 100 to the platform increases supply by 100. Circulation changes only when those credits leave the platform. |
| Who holds credits now? | Check the number of positive wallets, their median and the share held by the largest 1%. Stock reflects the current balances, including suspended accounts, even when viewing a past period. |
| Which activity changed? | Select either currency in **Channels**, then choose a reason to see individual entries. Follow related transactions for exchanges, fees and refunds. |

A fishing trip might use game credits and pay general credits. One trip can
appear on both sides. Keep the currencies and their transaction counts
separate. Sketch paper and brushes have their own reports.

When circulation rises, check whether more people played or used the
service over the same dates. If both circulation growth and active users
double, growth per active account holds steady. Compare the median and
largest wallets to see whether the growth is concentrated.

A Blue Whale honor is a useful check. Claiming one adds 10 to donation credit.
It issues no general or game credits, so the two wallets and their income
totals stay unchanged.

Operation details cover the last 30 days. Older periods use retained totals
and may expand to full site hours. Check the displayed dates and coverage
warnings. A missing opening balance means the available history cannot
establish it. The audit page is read-only.

## Manage platform credits

Only the [administrator account](configuration.md) can open **Platform
credits and funding**. Both platform balances carry over on upgrade. Either
can run a deficit. Issuing, retiring or converting credits at 1:1 changes
platform balances without touching user wallets. Check the balances on
the confirmation screen, enter a reason and confirm once. Open the linked
ledger entry to verify the amount and reason.

If no receipt arrives, stay on the page. **Check original action** sends the
same request with the same ID. If the change went through, you get the
original receipt. If the first request never reached the site, checking can
complete the change. **Check later** closes the form. Use **Review action**
on the same page to reopen it. Starting a new adjustment could move the
credits twice.

To review an adjustment, open **Management history**, select **Platform
credits and funding** under **Area**, and choose **Individual operations**.
Open **Details** to compare the recorded values. For a posted adjustment,
select **View this entry** to see the amount and reason in the ledger.
Use Back to return to the same record. Management history can outlast
the 30-day ledger detail window. A failed request or a repeated check
can appear in the history without a second credit entry.
When another tab saves a setting, compare its new value with your draft
before submitting it.

| When a payment settles | What happens |
| --- | --- |
| Charity API call | The platform keeps the configured percentage of collected regular fees. The default is 0%. The remaining fees and all collected penalty surcharges are retired together. If payment falls short, regular fees count first. Unpaid debt keeps its previous treatment. |
| Cyber loan | At confirmation the platform pays game credits and receives general credits in one transaction. The borrower's general balance can go below zero. Later income covers the shortfall. |
| Pond fishing or blackjack | The stake is retired in its original currencies even if the player wins nothing. Prizes are issued separately. The platform keeps its share of the prize deductions. Welfare and Thursday allocations keep their own destinations. |
| Other tickets without a cut | The full payment goes to the platform in the currencies paid. A cancellation refunds the original payment. |
| Player against player | Players keep their winnings under the game's rules. Only the platform's share goes into its holdings. |

The service checks for pending API fees at startup and normally every five
minutes. It settles the current batch before applying an administrator's
change. Fractional millicredits carry forward. A change to the retention
percentage only affects later settlements.

### Move credits into or out of activity pools

Open **Platform credits and funding** or follow **Transfer credits** from
the current pool in **Activities**. Each pool keeps its own balance in
general credits. Only the platform can issue or retire credits.

1. Choose a pool and direction. Check the Thursday date. During the event,
   the pool accepts deposits only. You can fund an unscheduled event in advance.
2. Enter the amount and a reason. Review both balances. The platform can
   run a deficit. Neither pool can. Ordinary claims and game proceeds can
   change the available balance while you fill out the form.
3. Confirm once. Open **View this entry** to see the direction, amount
   and reason. If the event changed dates, reopen the form for the new date.

A transfer from the platform adds to circulation without changing supply.
For example, moving 100 general credits into welfare reduces platform
holdings by 100 and increases the welfare pool by 100. A later welfare claim
uses general credits from that pool to give the player the same number of
game credits. Check each currency separately in **Credit audit**.

To move funds from one pool to the other, return credits to the platform
first. Review that receipt before making the second transfer.

A receipt describes one transaction. The balances on the page show what
is available now. If you return the entire amount in a second tab while
the first tab is waiting for a receipt, check the original deposit in the
first tab. **View this entry** still takes you to the deposit. The pool
balance already reflects the return.

### Set aside campaign funds

To fund a campaign, set an **award fund limit** and transfer general credits
into the fund. Both start at zero. The limit includes reserved amounts.
The platform can transfer credits even if this creates a deficit. The award
fund itself must always cover its commitments.

For example, transfer 100 credits and reserve 20 for a code with two uses worth
10 each. After one redemption the fund has 90, with 10 still reserved. You
can return up to 80 to the platform. Disabling the code frees the last 10.
See [reward funding](rewards.md#choose-a-funding-source) for the full rules.

For request parameters and response fields, see the
[API contract](api-contract.md#12-economy-and-inactivity-administration).
For retention and deletion, see the [data lifecycle](data-lifecycle-checklist.md).
