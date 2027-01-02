# Candidate validation and deployment

Keep evidence tied to the candidate commit/tree, relevant inputs and lock hashes,
toolchain, command, environment, time and real exit status. Reuse matching results.
Schema, DTO, root wiring, dependencies and lifecycle changes invalidate the
corresponding integration evidence. This checklist does not assert that a check
has passed.

## During development

- Update implementation, affected tests, shared typed fixtures and independent
  expectations in the same logical change. Copy and style changes need only
  proportionate validation.
- Use the shared risk plan for Go packages, race, frontend tests, browser specs
  and real-backend suites. Unknown impact selects complete coverage. Run affected
  browser tests before review. Commands and scope rules live in
  [CONTRIBUTING](../CONTRIBUTING.md#required-checks).
- Check test discovery after additions, deletions and renames. Timing data only
  balances work; missing timings must never exclude a test.

## Stable candidate

- Use two tabs for the same login, then change accounts in one tab while a
  read in the other is still pending. Check delayed responses, MFA, log
  exports, donations and chargeable actions. Verify the login cookie is
  issued only at sign-in, idle expiry still applies, logout still revokes
  access and existing browser audit associations remain available for review.
  Check the default and site-specific privacy text in both languages.
- Load activities with an interrupted response, a silent stream and a
  permission denial. Check retry and navigation with two pages open.
  Confirm that a Thursday entry with too few general credits explains the
  shortfall and leaves the balance and attempt count unchanged. Test touch
  input on a short screen with the draw bar in and out of the viewport.
- Change the viewport and text size separately with keyboard focus on a
  failed log search. Keep the message and retry action in view. Move focus
  elsewhere during the next retry and verify that it stays there.

- Test model selection with one declared operation unavailable, one usable
  only by another account and one available through conversion. Carry the
  selected operation into setup and debugging. Compare full routes and
  fallback routes with automatic omission off and on. Include manual
  exclusions, protected settings, valid zeroes and invalid inputs. Check
  actual upstream calls, stream termination, single settlement, log fields,
  appended CSV columns and format 44 account export independently.
- Exercise owner and steward model edits in two tabs, including unrelated
  drafts, conflicting settings and inherited cache rules. Use a narrow
  viewport with enlarged text for per-model quotas. Verify the last column
  and action controls after horizontal scrolling.
- Inspect a log with pending filters, restore the draft and export the applied
  results in WebKit. Compare the same IDs with direct queries. Check audit
  links with malformed dates and run Thursday scheduling across a site-day
  boundary with a skewed device clock.
- Interrupt a Lake Notes cast or Blue Whale launch before the reply. Verify
  pause, read-only recovery, keyboard focus and resume. Compare known HTTP
  outcomes and writer holds with the [minute aggregates](deployment.md#reading-the-minute-aggregates).

- Play a free companion match from each game and replay a completed game from the player's seat. Verify blind setup, simultaneous choices, returning to an active game, the 20-second execution deadline after queueing and pinned program versions. Check personal and global history permissions and account export/deletion.
- Check restart cancellation, original-source refunds and reservation release for each affected game, including repeated starts. A normal restart keeps sealed Blue Whale voyages. Separately verify the [settlement from sources earlier than schema 64](database-upgrades.md#sources-earlier-than-schema-64) for both playing and sealed voyages. Confirm that converting schema 64 preserves both states. Preserve committed results and Whale Haven visits, wages and offline production. Test the optional Linux upload component under its documented limits when included in the candidate.

- On schema 65, verify the converter preserves existing Fat Fish levels and active tickets. Check that automatic sampling changes default to off, that historical records retain unknown values, and that cancelling the index rebuild rolls back the entire transaction.
- For sources on schema 64 or earlier, export any Fat Fish designs you want to keep. Check the affected counts in `fat_fish_reset` and verify the [Fat Fish reset](database-upgrades.md#fat-fish-data-loss-in-schema-65). Verify ticket refunds to the original players, unchanged settled payments and rewards, removal of designs and progress, and a closed activity with no schedule. Check that a second run preserves new play.
- Validate fresh v1.6.3 startup and a direct restart on an exact v1.6.2 database.
  Check schema 66, the `v1.6.2` marker, manifest and DDL hash. Verify the registered offline
  conversions from each released database layout used by v1.3.10 through v1.6.1. Check fresh/converted target equality,
  rollback/cancellation, re-entry and upgrade-then-start. Verify older, newer,
  unknown and incomplete storage is rejected by the service before migration,
  repair, checkpoint or recovery writes. Check descriptor source coverage and
  that startup/deployment paths never invoke the upgrader implicitly.
  Preserve current-schema validation and business recovery. Check that
  endpoint-key and charity-model deletion use indexes for their referencing
  history tables and preserve cascading behavior.
  Preserve credentials, operator settings, legal overrides, balances, compatible game saves,
  unrelated activities and receipts. Rehearse the v1.3.12 bridge for earlier registered
  sources. [Database upgrades](database-upgrades.md)
- Keep content-only catalog/template/period edits free of DDL and preserve administrator
  edits, historical eligibility, pity and claims. Recheck exports and deletion
  for every new user-associated record.
- Verify independent attendance periods, sparse cumulative/consecutive tiers,
  automatic grant rollback, concurrent and cross-midnight retries, a rebuilt
  streak without repeat rewards, future site-calendar ranges and immutable
  started rules. Include owner export/deletion and the primary-page cards.
- Check service-health and reset-receipt times with an EST browser and UTC+08:00
  site. Exercise separate rate-limit release as donor, administrator and permitted
  steward, including late-request fencing and preserved failures/limits.
- Check the current account export includes own stored/effective steward permissions,
  retained policy history and personal-model header configuration, but excludes
  temporary generated values, shared charity settings, pressure samples and
  caller-parameter receipts. Include own pond queue/statistics and safe browser
  association observations, per-model quota limits and usage, and Whale Haven
  balances, adopted home, foraging and feeding state, and currency movements.
  Verify owner isolation and the browser download of
  `nonbiriapi-account-export-v44.json`. Check model/user deletion, late completions
  and the zero/default/positive idle-lifetime cases across all five session header formats.
- Verify total and recurring quota limits at both key and model scope. Check
  usage and outstanding reservations after conversion, and settle a dispatched
  request under its captured rules. Cover matching model bindings and independent
  models on the same key.
- With [Discord follow-up checks](discord-access.md) enabled, narrow a rule
  without signing in again. Compare the stored decision, export, non-exempt
  counts and background access. Try an idle account, an event arriving
  during a rename and a newly excluded role that has never been queried.
  Return all referenced servers to sign-in only and check that evidence clears.
- Check Google model quota waits across matching bindings, independent models
  and credential versions. Exercise expiry, release and valid retry-header
  precedence. Open logs by exact request ID and verify role-scoped streak
  changes, wait details and disablement triggers across attempt pages.
- Verify that Whale Haven and cash-out start closed on fresh installs and
  upgrades from schema 54. For schemas 55, 56, 59, 62, 63 and 64, compare both
  switches with the source. Test enabled settings, an explicit zero cut and
  a custom daily limit. Read a previous settings revision as well as the
  latest one. Check the new search defaults of 75% and 16 open homes.
  With two accounts, check consent, visit and wage settlement, social caps and
  closure. Verify whole-lot exchange, all three cuts, daily and wallet caps,
  reward grants before adoption or while closed, and permitted resource editing.
- Exercise shared-credential rotation with old approved uses, whole-submission
  review with versioned per-service snapshots, explicit service expansion without budget reset, model target ordering
  and independent directory refresh. Verify ownership, revision conflicts,
  unknown-result retry, deletion and late completion across these relationships.
- Verify both explicit Gateway versions and all four native service paths/headers,
  retaining existing v3 configuration. Reuse valid codec checks and cover real
  registry/preflight, bounded Responses storage policy, attribution, discovery,
  export/deletion and accounting integration. Check v3 dimensions rejection, v4
  dimension validation, image base64 boundaries and unknown rerank usage. Offline
  protocol fixtures do not establish paid deployment/model availability.
- Check sparse Responses completion, generated-history replay, Anthropic thinking,
  Gemini signed-part order and continuation refusal, Gateway reasoning/tool
  metadata, optional usage and valid failure usage. Exercise both forced
  transport directions with large audio, multiple reasoning items and
  oversized immutable snapshots; preserve explicit failure and byte limits.
- Verify continuation affinity against the actual selected credential version,
  including old approved credentials, rewritten histories and mixed bindings.
  No source identifier may leak through the opaque token.
- Exercise Codex login, cancel/expiry, serialized refresh, disconnect and late
  callbacks; verify individual steward assignments and reject global defaults,
  automatic review and public routing. Distinguish controlled fixtures from a
  real administrator-completed account/workspace authorization and model call.
- Check failure diagnostics across preflight, transport, upstream/protocol,
  conversion and client delivery, including assistant/image entry points.
  Verify permission projections, missing historical evidence and cleanup.
  Review management names after rename/deletion, true before/after values,
  same-value writes, sampled batch impacts and asynchronous outcomes.
- Validate pressure administrator/L5/L6 session access, CallerKey/ordinary-user
  rejection, stale values and revoked access, foreground refresh, minute-window
  boundaries and restart persistence without reading historical request logs.
- Verify caller-parameter neutrality only with strict structured evidence and
  unchanged original input; ambiguous errors must retain normal failure handling.
  Exercise an existing streak, repeated completion and transaction rollback.
- Check account deletion with expired terminal logs and mixed settled/in-flight
  requests, preserving accounting, retained log snapshots and rollback.
- Verify all 55 steward policy flags, whole-donation scopes and current target hierarchy
  across sessions, CallerKeys, queued work and approved assistant plans. Check
  whole-plan rollback, human decisions, mode changes, tool-result budgets and
  restart recovery without duplicate operations.
- Check assistant request cleanup retains conversation originals, memories,
  review evidence and token statistics; chat clear only resets active context.
  Keep chat/automatic review off, new pools unpublished and R-18 artwork disabled
  by default. Check artwork classification, direct delivery and static fallback.
- Cover ownership, secrets, SSRF, original-input abuse priority, ledger atomicity,
  cancellation, bans and deletion races in the affected paths. Redemption tests
  distinguish invalid/already-claimed codes, first business refusals, later
  repeats, rolling-window boundaries and idempotent retries.
- Complete ordinary Go, populated conversion/upgrade, the applicable full race
  catalog, frontend unit/type/lint/build, browser smoke and real-backend suites.
  Retain required Go/Web check names and failure/cancellation propagation.
  Complete dependency, license, vulnerability and CodeQL checks; an unavailable
  scan is not a pass.
- Inspect desktop/mobile, light/dark and keyboard flows, including the three
  appearance intensities, system/manual preference priority, background-view
  return and reachable management back controls. Cover same-account
  session refresh during gacha entry, account switching, short/long SSE outages,
  delayed LinkLink responses, hidden-content loading and stale deployment assets.
  Preserve approved game designs, animations and reduced-motion fallbacks.
- Check shared controls with nested sheets, native dialogs, menus and fullscreen:
  keyboard containment and restoration, visible labels and errors, preserved
  drafts, disabled form state and background isolation. Verify request-log
  service filters through real role-scoped APIs, pagination, browser history
  and JSON/CSV exports.
- Compare startup, SQL count, allocation and response timings with fixed inputs.
  Record CI queue, setup, build, test and runner usage from normal runs. Reduced
  effective coverage is not a performance improvement.
- Build clean Windows/amd64 and Linux/amd64 pure-Go dist artifacts. Record exact
  revision, tree, toolchain, build flags and SHA256; verify isolated startup and
  embedded resources. One frontend build supplies both stations, notices and
  the hash manifest.
- Review the cumulative diff, generated output, LF and sensitive-file exclusions.
  Reconcile API, configuration, lifecycle, deployment and developer documentation.

## Integration and production

1. Push one PR to protected `master`. Inspect existing/running candidate checks
   before scheduling any full run; a full PR run is sufficient. Merge normally
   after the required checks. If master advances, merge it and verify the affected
   inputs without rewriting shared history.
2. Compare the merged tree with the tested candidate and reuse valid evidence.
   Verify the independently triggered master security checks. Build the trusted
   final artifact from the exact merge commit and the selected release tag.
3. Follow the [deployment procedure](deployment.md): validate source compatibility,
   rehearse changed storage behavior on a consistent copy, close admission, stop,
   take one complete recovery snapshot, explicitly invoke the matching offline
   upgrader if required, clean deprecated environment keys and start the target once.
4. Verify local identity and readiness, then both public stations and changed
   pages alongside about 60 seconds of observation. Check the deployment tool's
   [recovery boundary](database-upgrades.md#recovery-after-an-interruption).
   Preserve the target once the cutover is committed or reopening is recorded
   or attempted, even if public checks fail.
5. Remove completed validation copies and duplicate artifacts. Retain the two
   latest eligible ordinary recovery sets and any independently required sets.
   Record the deployed revision, artifact checksum, checks and recovery references.

Deployment, tags, GitHub releases and publishing instance legal text are separate
actions. A deployment may use an exact commit without a tag or GitHub Release.
Create the annotated tag and source release from the reviewed merge commit.
Record source release and production deployment results separately.
Apply instance security prerequisites before deployment when needed. Revise the
maintained legal draft for the intended behavior and distinguish it from the
currently effective text; publication follows the administrator workflow.
