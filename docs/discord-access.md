# Discord membership checks

Start in the admin station under **Site settings → Access → Discord access rules**. A new installation needs a rule before non-exempt users can sign in. Normal Discord sign-in uses the OAuth scopes `identify guilds.members.read`. The server discards the user access token after sign-in. To run without a bot, set every server in the rule to **Sign-in only**. Removing the token alone leaves the saved checks and enforcement setting in effect.

## Build a rule

Add a server by ID. Give it a label you recognize. With a configured bot, **Look up names** can read the server and role names for a community that has installed the bot. Review the names and choose which to use. The IDs continue to identify the server and roles after a rename. You can always paste IDs and enter labels yourself.

For example, to require a library card plus either book club membership or librarian status, choose **all** at the top level.

- Require the Reader role in Library.
- Add an **any** group. Accept membership in Book Club or the Librarian role in Library.

You can exclude a condition or an entire group. A rule must reject a person outside all listed servers. A lookup failure provides no evidence for an exclusion. If one role is deleted, a confirmed match on another role in the same **any** group still works, even on the same server. The first available server in the saved order supplies the display profile.

Administrators can exempt existing accounts globally or choose **require**, **inherit** or **exempt** on a user's profile. An explicit user choice takes precedence. These settings never override manual bans, blacklists, deletion, registration controls or MFA.

## Choose the least access each community allows

| Mode | What happens | Community setup |
| --- | --- | --- |
| Sign-in only | Check the user during OAuth. No background access to this community. | No bot needed. |
| Query | Look up a known user on first use and when the last check is due. | Install the bot in this community and verify that it can [read one guild member](https://docs.discord.com/developers/resources/guild#get-guild-member). |
| Member events | Apply arrivals, role changes and departures as Discord sends them. Use individual queries to fill gaps and recheck active accounts. | Install the bot and enable [Server Members Intent](https://docs.discord.com/developers/events/gateway#privileged-intents). |

For the last two modes supply the raw token as `NONBIRI_DISCORD_BOT_TOKEN` in the service environment and restart the service. Keep the token out of site settings, source control and support requests. This integration needs no administrator grant, message content, chat commands or member enumeration. Check permissions inherited from the server's default role.

Discord grants Gateway intents to the application. A bot connected for one server can receive [membership events](https://docs.discord.com/developers/events/gateway-events#guild-member-remove) from its other servers. NonbiriAPI discards events for other modes and unconfigured servers before looking up an account. If a community prohibits even the receipt of such events, keep that community on sign-in only without this bot, or use query mode across the whole deployment.

## Try it before enforcement

1. Keep **Observe** selected. Existing access continues while the bot records outcomes. OAuth rules still apply at sign-in. Test with a volunteer account, remove its role and restore it.
2. Check the last verification, event connection, affected servers, retry time and counts. Counts describe non-exempt accounts with a stored check. An account that has never been checked is absent from all three counts. Review unknown results before enforcement, especially after changing sign-in-only conditions.
3. Select **Enforce** when ready. To stop enforcement immediately, return to **Observe**. To stop all post-login checks, use sign-in only on all referenced servers. Saving that change clears stored observations.

An active account is normally rechecked every 24 hours (1–720). A previous result can remain usable for 6 more hours during outages (0–720). Rate limits delay retries. An explicit departure or lost required role takes effect immediately upon verification. A disconnected Gateway attempts to resume. When replay is impossible a small set of recent users is queued and others are checked on access. An idle account needs no daily poll.

With enforcement, the service suspends business access for a confirmed mismatch. It reports temporary unavailability if decisive evidence is missing or too old. A failed request for server metadata, a bot permission failure, rate limiting or a known deleted role does not prove a departure. Sign-in-only conditions in mixed rules use the last OAuth result. When that result is missing, the user may need to sign in once. Switching to enforcement with no working bot can leave users without valid evidence.
Suspension preserves balances, collectibles and credentials. New calls and other business activity are blocked. Donated keys are excluded from routing and discovery while their owner is suspended. Other donors can still serve requests. Already dispatched work can settle or be refunded. Affected users can still sign out, verify identity, export their data or delete their account. Publish an appeal contact in the instance privacy policy. When qualification returns, the same keys work again unless independently revoked.

## Change or retire a rule

Saving a rule updates the retained evidence and decisions together. The service removes facts for servers and roles no longer referenced, even if an account is idle or exempt or a server remains in the settings catalog. It reuses the original observation times. A new role is unknown until verified. For example, adding a requirement to **exclude** a role cannot admit someone whose membership in that role has never been checked. Another condition can still decide the result.

A rename or a switch between **Observe** and **Enforce** keeps the existing schedule. When switching one server to sign-in only, the service can reuse its latest observation if it came from sign-in. A timed bot response cannot become a permanent sign-in result. If the rule needs that server to decide eligibility, the user may have to sign in once.

To retire the bot, select **Observe**, set every referenced server to **Sign-in only**, then save. Verify that the retained counts clear before removing the token and restarting the service. This keeps the login rule in place.

The account export includes the saved decision, observation times, membership and matching role IDs. Deleting the account clears the record. Review the instance's privacy notice before enabling background checks.

## Configuration API

`discord_access_rules` is a JSON string in the site configuration. An empty string means no registration rule. This example uses two communities with different access arrangements.

```json
{
  "guilds": [
    {"id":"101","name":"Library","mode":"query","roles":[{"id":"102","name":"Reader"},{"id":"103","name":"Librarian"}]},
    {"id":"201","name":"Book Club","mode":"login"}
  ],
  "rule":{"op":"all","children":[
    {"op":"role","guild_id":"101","role_id":"102"},
    {"op":"any","children":[
      {"op":"member","guild_id":"201"},
      {"op":"role","guild_id":"101","role_id":"103"}
    ]}
  ]},
  "enforcement":"observe",
  "interval_hours":24,
  "grace_hours":6
}
```

The modes are `login`, `query` and `events`. Nodes support `negate: true`. Up to 16 servers, 8 levels and 256 nodes are supported. Use strings for all Discord IDs.

The offline upgrade converts an existing pair of server and role IDs to a single sign-in-only role requirement. An incomplete pair remains unconfigured. Existing user exemptions and account bans are preserved. The running service reads only the current format.
