# Performance validation

Run synthetic experiments against temporary databases and a local mock upstream.
Never point these tests at a deployed instance. Default admission limits remain
enabled; a rejected request is not counted as accepted throughput.

## Retained request counts in v1.6.3

Compare the count, ordered page IDs and row visibility within one read
snapshot. Include unfinished requests, completions exactly at the cutoff,
and requests that started earlier but finished later. Exercise sparse and
common operations, final outcomes and account filters with and without
SQLite planner statistics. Keep additional filters and cursor pagination
in the comparison. No new index or stored total is required.

```sh
CGO_ENABLED=0 go test ./internal/logapi -run 'Test(ManagementLog|OriginLogCount|OperationResultCount)' -count=1
```

On a synthetic database with 640,000 completed and 83 unfinished requests,
planner statistics and a warmed connection, the median of seven unfiltered
counts fell from 39.897 to 7.000 ms when all rows were retained. With about
one quarter expired, it fell from 47.454 to 17.188 ms. A smaller database
with 12,000 completed and 83 unfinished requests showed the tradeoff. A
sparse model-list filter with no expired rows took 75 µs instead of 50 µs.

A separate fixture had 144,000 completed and 83 unfinished requests. For a
site account with 129,675 matches, counting took 117.69 ms before and
8.33 ms after the change when all rows were retained. With about 99%
expired, the same filter took 118.50 and 119.62 ms. These medians use five
paired runs after warm-up, asking SQLite to release cached pages between
runs. The figures measure only the count query. Compare list rendering,
writer waits and total latency separately on your own workload.

## Catalog, fishing and ledger retention

Run the catalog experiments on the same machine, toolchain and fixture for each
revision.

```sh
CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/charityrouting -run '^$' -bench BenchmarkBrowseModelProjection -benchmem -benchtime=3x
NONBIRI_BROWSE_MIXED=1 CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/charityrouting -run '^TestBrowseMixedLoad$' -count=1 -v
```

With Go 1.26.11 on Windows/amd64, a page of 50 available models with 16 keys
took 24.40 ms before the v1.5.1 closeout and 4.50 ms afterwards in the
100-model fixture. At 327 models it took 23.36 and 5.91 ms. First reads on a
fresh connection took 76.85 and 73.47 ms. The reader caches compiled statements
within its existing SQL text and statement-count budgets and reads current
permissions and availability inside each transaction. On the warmed fixture,
SQLite reported 41,301 bytes of compiled statements on one reader before the
change and 374,365 bytes afterwards. With four readers, two writers and recurring limits,
16 catalog reads, 16 capability reads and 32 claims finished in 438 and 175 ms.

For a 12,000-player fishing payout leaderboard, reading the first page and
the middle-ranked viewer's position took 18.88 and 1.25 ms. The equivalent
120-player case rose from 0.26 to 0.43 ms. A sweep of 1,600 previously compacted
check-in awards took a median of 21.41 and 8.36 ms over three passes. The
sweep preserves the referenced headers. Compaction of new entries still checks
each operation's conservation and balance before committing the batch.

## Cleanup and foreground writes in v1.6.2

A pass with no expired request logs can finish on a reader. When work exists,
the writer selects and deletes a bounded batch in one transaction. The
predicate still protects held and unfinished requests. Ledger cleanup
checks balances and active challenges in its transaction. These changes do
not move the cutoff, defer settlements or change the six-hour interval.

A local Windows/amd64 test with Go 1.26.11 used four fresh synthetic databases.
Each run processed 7,600 expired records, kept the same 20 recent records
and reached the same sequence (15,216). The ten-second load combined 24
fishing clients with 60 page reads per second and recorded 744 requests.
The variants ran in the order shown. Times are milliseconds.

| Run | Cleanup elapsed | Writer pool wait, sum | HTTP p95 | HTTP requests at least 20 ms |
| --- | ---: | ---: | ---: | ---: |
| Previous, first | 6,647 | 2,467 | 16.4 | 23 |
| Batched, first | 6,259 | 2,067 | 14.9 | 9 |
| Batched, second | 6,356 | 2,230 | 15.4 | 14 |
| Previous, second | 6,495 | 2,251 | 14.7 | 11 |

The two batched runs together took 4.0% less elapsed cleanup time and
accumulated 8.9% less writer wait. The faster previous run had a lower
HTTP p95 than either batched run. The comparison does not establish a
general improvement in tail latency. When testing on a different workload,
verify the retained set, balances, holds and cleanup progress as well as
the [writer measurements](deployment.md#reading-the-minute-aggregates).

## Request log searches

In v1.6.2, bounded probes choose between starting with a small set of
matching attempts and walking a narrow log time range. The final predicate
counts the complete visible result. Separate attempts on one request can
satisfy separate filters. Page membership, background searches and exports
use the same criteria. New indexes have a disk and write cost.

In a 144,000-row synthetic fixture the median time for choosing a plan,
counting and selecting IDs for a busy endpoint over the final 15 minutes
fell from 170.64 ms to 6.68 ms. With updated planner statistics, the same
comparison was 172.16 ms and 6.20 ms. Both paths had the candidate indexes,
one warm-up and five measured runs. The final 500 rows included six
attempts per completed request. The test checked all expected IDs independently
and excluded display-column loading. Do not interpret it as end-to-end latency.

The following separate experiment examines the earlier indexes for status
and model filters. With Go 1.26.11, run it on a local temporary database.

```sh
NONBIRI_LOG_SEARCH_SCALE=1 GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=3 \
  go test -p 1 ./internal/logapi -run '^TestLogSearchAccessScale$' -count=1 -v -timeout=20m
```

The test uses the full SQLite schema at 10,000 and 100,000 logs, with tied
start times, expired and unfinished requests, and skewed error and model
distributions. It compares exact counts, ordered first and last pages, and all
collected IDs plus completion times. It loads each result, verifies agreement
across layouts and records plans before and after `ANALYZE request_logs`.

At 100,000 rows, without planner statistics, 90 retained logs matched the
rare error. Exact count P99 fell from 94.24 ms to 0.55 ms with the partial index shipped in v1.4.3. The first ID page fell from 16.86 ms to 0.53 ms. With a cold
charity model, a frequent error and a time range, adding the model and route
to the retention-covering index reduced the median count from 12.51 ms to
0.52 ms. The original model-first plan was still below the timer resolution
for that combination. The selected index occupied 389,120 bytes with the
fixture's short model names. Index size depends on error frequency and name
length.

A fixed concurrent run issued 100 synchronous administrator repository pages
and 100 writer transactions, each finishing up to 20 requests. Page P95/P99
went from 94.61/102.36 ms to 1.50/2.03 ms. Isolated batches of 200 requests
had median insert and finish times of 11.15/8.51 ms at baseline and
16.89/9.82 ms with the new index across five batches. Model-only filters kept
their existing index. The broad ordered collection still consumed about
114 ms for 90,015 rows. Full table statistics helped the heavy-owner rare-error
query, while changing some choices for selective model and date combinations.
Service startup and log reads perform no planner-statistics maintenance.

## Diagnostic history and idle image tasks

Diagnostic deduplication selects the existing partial unique index for the
request, image task or assistant operation being recorded. The former combined
nullable predicate scanned retained error bodies. The revised equality lookup
preserves event identity, body budgets, deleted-owner handling and the original
write transaction; it adds no index or schema change.

Run the bounded experiments serially with Go 1.26.11:

```sh
NONBIRI_ERROR_LOOKUP_SCALE=1 GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 \
  go test -p 1 ./internal/observability -run '^TestErrorRecordingScale$' -count=1 -v
NONBIRI_ERROR_MIXED_LOAD=1 GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 \
  go test -p 1 ./internal/app -run '^TestApplicationErrorHistoryMixedLoad$' \
  -count=1 -v -timeout=10m
NONBIRI_QUERY_SCALE=1 GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 \
  go test -p 1 ./internal/imageactivity -run '^TestIdleQueueExpiryScale$' -count=1 -v
```

The error experiments retain 10,000 or 100,000 independent request errors with
512-byte bodies. The application experiment performs 60 successful calls,
60 failed calls, 60 catalog reads and 60 session reads through eight workers.
It verifies exact HTTP outcomes, saved bodies and byte budgets, terminal
accounting and ledger consistency. Setup and warmup are outside the measurement.
Compare identical test inputs against the original and revised implementations;
`NONBIRI_ERROR_LOAD_VARIANT` only labels the output.

One Windows/amd64 run with SQLite 3.54.1 produced these before/after totals:

| Retained errors | Chat writer transaction time | All writer hold time | Writer pool waiting | Failed-call p95 |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 294 / 35 ms | 1,338 / 1,110 ms | 2,927 / 1,746 ms | 126.59 / 89.53 ms |
| 100,000 | 3,498 / 32 ms | 4,579 / 1,143 ms | 14,220 / 1,913 ms | 353.80 / 89.31 ms |

Waiting is summed across concurrent operations, not elapsed time. Hold and
transaction spans overlap and must not be added. Background batch counts can
change with timing: at 100,000 errors, claim-batch transactions rose from 79 to
203 and their cumulative hold rose from 350 to 436 ms. This single sequential
comparison shows the cost of the lookup under fixed synthetic work, not a
production throughput guarantee or a reduction in every operation count.

Image-task expiry now checks the reader before taking the writer. A nonempty
pass retains its bounded transaction and rechecks the deadline and state before
refunding. An arrival after an empty probe is handled by dispatch or the next
worker pass. With 1,000 and 10,000 terminal tasks, 100 empty passes took zero
write transactions instead of 100. In the concurrent read/write sample, writer
waiting fell from about 30/26 ms to zero while elapsed time stayed near 31–34 ms.
This measures removed idle contention; it does not attribute all unclassified
production transactions to this worker.

## Sliding quotas and model projections

Browse queries reuse persisted sliding-window totals in their current read
snapshot. They subtract facts leaving the window, add facts reentering after a
calendar boundary moves backwards, and add new facts. Missing or disjoint windows
use the original full-range aggregate. A time-span heuristic also selects that
fallback when the changed ranges are at least as wide as the new window.
It avoids scanning a mostly expired old window, but does not estimate bucket
density. Exact U128 arithmetic, pending and started reservations, current
permissions and authoritative claim writes remain unchanged.

Capability reads recent-success statistics only for models it returns. A catalog
availability filter supplies the matching projection value in the same snapshot.
There is no cross-request permission, balance or quota cache.

```sh
GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/donationquota ./internal/charityrouting -run '^$' \
  -bench 'BenchmarkBrowseSlidingWindow|BenchmarkBrowseModelProjection' \
  -benchtime=1x -count=1 -timeout=15m
NONBIRI_BROWSE_MIXED=1 GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 \
  go test -p 1 ./internal/charityrouting -run '^TestBrowseMixedLoad$' \
  -count=1 -v -timeout=10m
```

The fixed mixed workload uses 100 or 327 models, 16 keys and varied binding
counts. Four readers perform 16 filtered catalog and 16 capability calls while
two writers complete 32 quota claims through reserve, reconcile, start and
idempotent settlement. Rule cases concentrate 1,000 or 10,000 historical buckets
on one key, with 16 on each other key and a window 60 seconds stale. Assertions
check complete results, exact quota exhaustion and rollback of the next claim.
This is service-level concurrency on the real SQLite engine; HTTP, upstream
work and the user credits ledger are outside this experiment.

One Windows/amd64, Go 1.26.10, SQLite 3.54.1 comparison produced these cumulative
milliseconds, before / after:

| Models / recurring rules | Batch elapsed | Reader pool waiting | Writer pool waiting | Writer hold |
| --- | ---: | ---: | ---: | ---: |
| 100 / none | 798.57 / 628.85 | 1,195.97 / 947.38 | 79.98 / 77.09 | 82.51 / 77.09 |
| 100 / 1,000 hot-key buckets | 2,932.94 / 1,161.04 | 3,956.94 / 2,026.63 | 127.35 / 98.22 | 125.69 / 98.73 |
| 327 / none | 1,083.31 / 839.15 | 1,846.71 / 1,550.86 | 89.68 / 68.06 | 87.68 / 69.06 |
| 327 / 10,000 hot-key buckets | 12,027.50 / 1,542.34 | 16,459.51 / 2,867.24 | 168.97 / 101.10 | 164.27 / 109.54 |

Writers finish before the fixed readers, so this does not model a sustained
arrival rate. In the 327-model no-rule case, capability median latency rose from
100.67 to 101.82 ms despite lower batch time. An earlier isolated unfiltered
catalog run rose from roughly 16 to 18 ms; mostly expired window reads also
retained a small overhead. Production rule prevalence and window freshness are
not established by these fixtures, and the measured latency samples do not
constitute a production SLA.

## Charity log search combinations

Model-name search now reuses the same bounded historical-name lookup when
combined with status, time, identity, attempt and diagnostic filters. The lookup,
exact count and page share the authorized read transaction. Up to 4,096 distinct
route/name pairs are enumerated through the existing index; larger histories
fall back within the original query deadline without dropping matches. There is
no separate 64-match limit, new index or cross-request authorization cache.

`BenchmarkCharityModelCombination` and `BenchmarkCharityModelBroadMatches` compare
the previous row-by-row substring predicate with the complete lookup, exact count
and consumed 50-row page. A Windows/amd64 run with Go 1.26.10, SQLite 3.54.1,
`GOMAXPROCS=2` and three iterations per case produced these local results:

| Synthetic distribution               |      Rows |    Previous |     Revised |
| ------------------------------------ | --------: | ----------: | ----------: |
| Sparse model + status 400            | 1,600,000 |   403.63 ms |    15.79 ms |
| Same filter with a wide time range   | 1,600,000 |   207.97 ms |    16.40 ms |
| Same filter with a narrow time range | 1,600,000 |     2.44 ms |     6.77 ms |
| No matching model + status 400       | 1,600,000 |   201.98 ms |     4.18 ms |
| Broad match across 100 names         | 1,600,000 | 1,718.36 ms | 1,548.37 ms |
| Broad match across 4,096 names       |   160,000 |    29.54 ms |    48.18 ms |

Counts and page IDs match in every pair. Sparse combinations use exact
`(route_kind, model)` index seeks; the optimizer may choose a scan for broad
matches. A narrow time range can already be selective, so enumeration adds work.
High-cardinality fallback added about 8 ms in the measured narrow-range case.
Exact counting and sorting still grow with the matching history; these results
do not guarantee arbitrary-scale searches or represent production HTTP latency.

## v1.3.6 database follow-up

A read-only review of v1.3.5 fixed-label runtime counters covered 644 minute
windows from 2026-11-03 08:11 to 18:54 UTC and 313,108 completed HTTP requests.
Blackjack state reads accounted for 17,935 transaction observations and 323,195
aggregate active milliseconds. Idempotency recovery had 1,281 observations and
85,810 aggregate active milliseconds. These are cumulative observations, not
CPU time or end-to-end latency improvements. Unclassified database activity and
long-lived inference streams cannot be attributed to these paths from this sample.

Two local changes follow those observations. Blackjack reads seats once while
advancing elapsed decision batches in the same writer transaction, and clears
consumed pending actions in that snapshot. It introduces no cross-request cache.
Idempotency maintenance probes its covering indexes through the read pool;
an empty pass takes no writer, and a nonempty pass retains the original bounded
transaction and recheck. New work arriving after an empty probe is handled by
the next pass. A held-writer test verifies that an empty pass completes through
the reader; expiry and cancellation tests verify resumed cleanup.

`BenchmarkIdleDecisionAdvance` compares the previous repeated seat query with
the revised advance over a real canonical schema-48 SQLite fixture, before
attendance integration. One Windows/amd64, Go 1.26.10 run used 100 iterations
per case and `GOMAXPROCS=2`:

| Seats / elapsed seconds | Repeated query | Reused snapshot | Bytes before / after |
| ----------------------- | -------------: | --------------: | -------------------: |
| 1 / 1                   |        58.3 µs |         68.1 µs |        5,667 / 5,672 |
| 1 / 19                  |       410.8 µs |         51.0 µs |       59,566 / 5,664 |
| 9 / 1                   |        86.3 µs |         87.8 µs |      21,294 / 21,296 |
| 9 / 19                  |       741.4 µs |         76.5 µs |     309,246 / 21,293 |

The one-second cases show no improvement. This is a narrow idle-batch
microbenchmark, not a mixed-load or production throughput claim. The regression
test separately queues actions in different seconds, advances across the gap
and checks that each action, revision and settlement occurs once. Production
impact remains to be measured after an explicitly authorized deployment.

## Idle projection and balanced dispatch samples

These opt-in experiments use real temporary SQLite databases and the application
connection pools. Use the project's Go 1.26.11 toolchain and run them serially:

```sh
NONBIRI_PERFORMANCE_SAMPLE=1 NONBIRI_PREWARM_READERS=1 \
  GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/economyaudit -run '^TestIdleProjectionMixedLoadSample$' \
  -count=1 -v -timeout=5m
NONBIRI_PERFORMANCE_SAMPLE=1 NONBIRI_SAMPLE_LABEL=candidate \
  GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/claim -run '^TestBalancedDispatchLoadSample$' \
  -count=1 -v -timeout=5m
```

The projection experiment retains 1,000 or 100,000 recent ranking events. Three
workers perform ranking reads, real ledger/ranking writes and the three background
projection advances. The probe-heavy case uses 600 background rounds and 120
requests of each HTTP method; the write-heavy case uses 60 rounds and 600 requests
of each method. Both modes use identical foreground code. The writer mode passes
the same pool to the background services to exercise their original transaction
path; the reader mode uses separate pools. Final ledger and ranking projections
must match the submitted writes. This isolates background contention through
loopback test handlers; it is not a complete inference or production load test.

Pool waits, writer holds, full-operation percentiles and allocations are reported
separately. One Windows/amd64 run reduced probe-heavy writer holds from 1,920 to
164/180 for the two history sizes, and elapsed time from 239/276 to 196/237 ms.
GET p95 increased from about 1 to 2 ms. Write-heavy elapsed time was roughly
unchanged at 1,000 rows and fell from 1,051 to 1,005 ms at 100,000 rows. These
fixed synthetic observations do not establish a production speedup or an
improvement in every latency percentile.

The optional reader prewarm borrows both connections simultaneously and executes
a schema query on each; its cost is logged outside the measurement. Sequential
queries can warm only one connection. Omit `NONBIRI_PREWARM_READERS` when measuring
cold pool behavior, and preserve that result separately. An earlier cold-pool
diagnostic showed a slow first read when a second connection initialized; warming
both readers removed that tail in the diagnostic. Do not extend production
deadlines or conceal initialization costs based on steady-state results.

The balanced-dispatch sample retains 1,000 or 100,000 synthetic buckets. The
selected physical credential has 300 active one-second buckets; remaining rows
belong to unrelated physical identities. It submits 1, 10 or 100 copies of one
authorized candidate to the real scoring and claim function, retaining each
candidate's current authorization checks. Twenty transactions per case are rolled
back to identical inputs. Setup, acceptance and commit durability are outside
the measured work. Compare the same sample on the original and revised function;
`NONBIRI_SAMPLE_LABEL` only labels output and does not switch implementations.
This concentrated duplication measures the opportunity for transaction-local
load reuse, not a known production candidate distribution or mixed inference
throughput. Separate regressions retain different-credential isolation, stale
authorization and target rejection, admission/savepoint fallback, exact expiry,
saturated counts and visibility of a preceding request's reservation.

In one fixed before/after run, 100 repeated candidates reduced total writer
holding across the 20 transactions from 192 to 68 ms at 1,000 buckets and from
250 to 95 ms at 100,000 buckets. Elapsed time fell from 192.5 to 68.7 ms and from
250.8 to 95.9 ms respectively. The one-candidate case showed no clear benefit
(about 22–26 ms total in either implementation). The transaction count remained
20 in every case. These results measure shorter scoring transactions under
concentrated duplication, excluding commit durability and request concurrency.

## Running measurements

For a slow test package, record per-test progress before changing its timeout:

```sh
GOMAXPROCS=2 go test -p 1 -json -count=1 ./internal/auth > auth-tests.jsonl
GOMAXPROCS=2 RACE_TIMEOUT=10m scripts/race-check.sh -p 1 ./internal/auth
```

Go's test timeout covers the whole package, including all fixture setup; the
duration beside a running test in a timeout stack covers only that test. Choose
the diagnostic budget from measured fixture counts and case times. Separate
template construction, materialization, database opening and the tested work.
Use CPU and block profiles on a representative subset to distinguish parser or
initialization work from an application wait. Cumulative blocking samples sum
across goroutines and are not elapsed time. If separate runs show machine-wide
speed changes, compare warmed before/after fixtures in alternating order within
one process.

Explicit arguments to `race-check.sh` retain the complete requested test set and
flags. When no template environment is inherited, its ordinary-process builder
prepares one immutable empty database for that invocation; each test still gets
an isolated copy and runs the normal database validation. Inherited template
settings are preserved, including invalid settings that must fail validation.
The runner removes its temporary template and wrapper after completion. Catalog
and sharded runs report package discovery durations and current top-level tests
as they run, while retaining their complete grouped logs for timing analysis.

The ordinary and routine gates run an explicit `go vet` phase, so their following
test phase disables only the duplicate automatic vet pass. Standalone test and
race commands retain their own vet behavior. Timing hints balance the live test
catalog; they do not select coverage. Keep complete checks and failure reporting
when changing scheduling, and measure runner queue/setup costs before adding jobs.

Race preparation and workers use the same cache key inputs: Go sources, module
files, the runner script, and files embedded by the default build. This lets the
preparation job publish its current compiled packages before workers start. A
module-only key can restore an older build cache and prevent the newly compiled
entries from being saved, causing every worker to compile the changes again.
Keep both input lists aligned; include embedded inputs without invalidating this
cache for unrelated UI assets. The first run for changed inputs pays one cold
preparation cost, which must be included when comparing complete CI durations.

For focused read-path measurements, start with the bounded SQLite benchmarks:

```sh
CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/game/blackjack \
  -run '^$' -bench '^BenchmarkHistorySparseUser$' -benchtime=10x -count=1
CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/riskaudit \
  -run '^$' -bench '^BenchmarkRiskUsersSQLite$' -benchtime=3x -count=1
CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/riskaudit \
  -run '^$' -bench '^BenchmarkRiskSourceWatermarkSQLite$' -benchtime=10x -count=1
NONBIRI_PERFORMANCE_SAMPLE=1 CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/donation ./internal/resources \
  -run '^Test(DonationPage|CallerKey)PerformanceSample$' -benchtime=3x -count=1 -v
```

The history benchmark keeps three owned entries while unrelated retained tables
grow from 1,000 to 50,000. It measures the candidate query, excluding full history
projection. The users benchmark measures the repository method with 10,000 or
100,000 minute observations for 100 users. The watermark benchmark isolates the
two maximum-ID queries with equivalent indexes; it excludes scan creation and
its time-window count. Fixture creation is outside the timed work. Report these
scopes explicitly and compare the same inputs before and after a change.

The opt-in donation sample reads a full 100-row page with three sources per
donation, then adds 2,000 unrelated historical donations. It records query count,
elapsed time and allocations separately. The caller-key sample measures the two
independent lookups performed during request authentication; it does not model
writer contention.

Read-pool regressions separately verify that a held, authorized read snapshot
does not consume the writer, retains consistent counts and results through a
concurrent commit, and rechecks current permissions on the next request. An
uncontended lookup microbenchmark alone does not demonstrate reduced contention.

Choose the connection from the complete operation, including authorization and
helpers. `ReadOnly: true` on the writer pool still consumes its only connection;
`QueryRow` may execute a write with `RETURNING`. Pure projections use the existing
query-only reader pool, with permissions and related rows in one snapshot.
Release that snapshot before sending an HTTP response. Background
candidate and empty-queue checks can also use readers when the subsequent writer
transaction rechecks every predicate before changing data.

Inventory transaction entry points as well as SQL calls. Follow custom transaction
helpers, generic wrappers and authorization callbacks back to their callers;
a pure query may contain no direct SQL. Check each caller's side effects before
changing a shared helper used by both lists and retained-object reads.

Expiry materialization, legal-hold access auditing, claims and settlement remain
writer operations. A GET route or a method named `Read` is not enough to prove
that an operation is pure. Production constructors must receive the store's
reader explicitly when they accept separate database handles. Tests that pass
one handle for both pools do not validate this wiring. The shared
`dbtest.WithoutWriter` regression helper holds the writer, checks that a read
does not queue for it and verifies that the reader is released. Pair these cases
with current-permission, snapshot and read-before-write regressions as applicable.

Include offline verification wrappers that construct partial services without
calling the normal constructor. They must pass their isolated read-only database
to every reader used by the verification path.

For tests of operation deadlines and contention, initialize each reader with a
real schema query before the timed work; `Ping` alone does not load the schema.
Keep those setup costs separate from operation latency, and measure cold starts
separately. Do not extend production deadlines to cover test instrumentation.

Session validation checks current authority in a read snapshot. Both browser
stations persist idle renewal at most once every 30 seconds of activity.
For idle lifetimes shorter than a minute the interval is half the lifetime,
with one-second resolution. Clients receive the stored expiry, which can be
up to 29 seconds earlier than renewal on every request. Renewal and stale-session
cleanup acquire the writer and recheck current authority before changing data.
The session-reader regressions hold the writer while checking unchanged sessions,
then revoke or change authority between the read and renewal phases. They measure
writer acquisitions, the renewal boundary and immediate revocation.
Steward model details, cursor lists and price-template reads use the existing
reader pool; mutation and expiry-materialization paths retain their writer.

Runtime windows distinguish `session_read` from `session` and use fixed route
templates for administrator/steward model lists, details, bindings, candidates
and price templates. Object identifiers and query values are excluded. Compare
pool waiting, transaction time and connection holding separately; their cumulative
times overlap. A writer improvement alone does not establish that a separate
reader bottleneck or browser/network delay has been resolved.

For streaming accumulation, ordered failure folding and writer ownership:

```sh
CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 ./internal/connector/openai \
  -run '^$' -bench '^BenchmarkStreamAccumulation$' -benchtime=3x -count=1
NONBIRI_PERFORMANCE_SAMPLE=1 CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/charity -run '^Test(Fold|ServiceFold)PerformanceSample$' \
  -benchtime=3x -count=1 -v
NONBIRI_PERFORMANCE_SAMPLE=1 CGO_ENABLED=0 GOMAXPROCS=2 go test -p 1 \
  ./internal/clientguard ./internal/game/ranking \
  -run '^Test(ClientGuard|Ranking)ReaderPerformanceSample$' \
  -benchtime=3x -count=1 -v
```

The stream benchmark exercises the real Responses and flattened-chat consumers,
including terminal output, with 64 KiB or 512 KiB of text in 32- or 512-byte
deltas. It excludes networking, upstream generation and fixture construction;
allocated bytes are cumulative allocations, not peak memory. The key-fold sample
uses 1, 32 or 256 contiguous completed results. The service-fold sample uses 32
real dispatch associations, completing the leading gap in the timed transaction.
Both roll back each iteration to preserve identical inputs and exclude unrelated
completion/ledger work.

Client-rule and ranking samples compare the same work on the writer and reader
pools, with 0/100 rules and 1,000/20,000 eligible users. They do not model
production contention. Separate regressions hold or observe the writer, verify
concurrent write progress and fresh permission checks, and ensure MFA response
output begins only after its snapshot is released. Keep these ownership results
separate from small uncontended timing differences.

For a broader mixed workload:

```sh
NONBIRI_LOAD_TEST=1 CGO_ENABLED=0 go test ./internal/app \
  -run '^TestApplicationLakeMixedLoad$' -count=1 -v -timeout=8m
```

This experiment includes 220 models, 600 bindings, 70,000 historical fishing
batches and 385,000 outcomes. It offers 15 or 30 page requests per second, a
25- or 50-request directory burst, a simultaneous model-completion burst, and
4, 8, 16 or 32 active Lake Notes players. Every player's checkpoint arrivals
remain two seconds apart, even when a previous request queues. Each player
maintains its confirmed controller state and uses the real HTTP handler and
rules. A new cast receives only its initial control edge until wall time passes.
The test also varies stored basket size and active activity subscriptions.
It publishes current activity snapshots every two seconds to measure projection
fan-out separately from game settlement.

Set `NONBIRI_LOAD_OVERLAP=1` to add 1,001 expired terminal fishing batches at the
midpoint, create an actual broadcast reward through the administrator HTTP
handler, and run the normal recovery/retention order while checkpoints, pages
and model completions continue. The existing reward worker delivers the grant.
The report records seeded/remaining history, matched/successful recipients,
fixture-seeding time, maintenance-pass time and total overlap completion time;
all deliveries and accounting must converge. The artificial history insertion
also competes for the writer. Compare this mode only with another run that
enables the same overlap.

`LAKE_LOAD_RESULT` reports planned and submitted work, HTTP results, model
admission, queue delay, both pool waits, connection-holding phases, process CPU
time and memory. Model error codes and anonymous rejection-stage totals help
distinguish admission limits from unexpected service failures; HTTP 503 alone
does not establish a capacity rejection. Game profiles must match their committed revisions and JSON;
model claims, reservations and ledger recovery must converge. Transaction rows
overlap their phase rows and must not be summed with them. The operation window
contains only samples since the observer's last drain.

The default measurement window is 30 seconds per case. For fixture diagnostics,
`NONBIRI_LOAD_SECONDS` accepts an even value between 6 and 60. Short diagnostic
runs are not release performance evidence. The existing
`TestApplicationCatalogLoad` and `TestApplicationSyntheticLoad` cover page-only,
long-stream, concentrated completion, slow-reader and cancellation scenarios.

The streaming experiment reports `pages` grouped by phase and route, and
`pages_overall` grouped by route across the complete measurement window. A
completion phase may contain only a few page requests: its P95 can be its maximum
and must not be presented as a whole-window percentile. Always report the sample
count. CPU time includes the in-process load clients and mock upstream; Go heap
snapshots are neither process RSS nor a peak memory measurement.

Completion queue, execution, shared transaction and commit rows appear in
`last_window_operations`, alongside attempted batch-size counts, overflow and
independent recovery. This remains the observer's most recent window, not an
invented sum across its automatic minute drains. Inspect any emitted runtime
windows too when a case spans a drain. Queue and pool waiting overlap. Check
handler drain, caller percentiles and accounting convergence before attributing
an improvement to reduced waiting.

Compare identical seeds, data, build inputs, toolchain and machine. Record the
commit/tree and real exit status alongside each result. Report workload mix and
admitted/completed work, not only latency. Release targets are evaluated in the
result report, rather than enforced as machine-speed assertions in unit tests.

## Streaming, profile storage and idle maintenance

For smaller changes, measure the actual parser, storage codec or maintenance
entry point with the same fixtures and toolchain before and after:

```sh
go test ./internal/egress -run '^$' -bench '^BenchmarkParseSSE$' -benchmem
go test ./internal/lakenotes/rules -run '^$' -bench '^BenchmarkProfileStorage$' -benchmem
go test ./internal/claim -run '^$' -bench '^BenchmarkEmptyOrphanSecretMaintenance$' -benchmem
```

The SSE benchmark covers short, multiline and fragmented events. A buffer may
be borrowed only until the next reader operation; both the parser and routed
response consumer must retain event data across refills. Large fragmented
events still need owned storage, so do not extrapolate short-line gains to them.

Profile storage benchmarks use empty and full baskets, preserving decimal
amounts and exact binary64 clock bits. Saved fixtures from the prior encoder
check field compatibility independently of JSON object ordering. Rule-file
identity changes also require the active-cast compatibility path and tests,
even when the refactor leaves game behavior unchanged.

Idle cleanup benchmarks retain live credentials at two scales. Reader probes
avoid writer occupancy when there is no work; their scans still depend on the
retained dataset. Separately verify that an empty pass finishes with the writer
held, and that new references, expiry and cancellation are checked correctly
when a positive probe reaches the transaction. Allocation, reader work and
writer ownership are different measurements.

CI reuses immutable closed historical fixture images, with a private database
copy for each conversion test. The independent released-program fixture still
checks source provenance. Serial SQL pagination, stake/return and historical
data-preservation matrices run in the ordinary suite; race coverage retains
competing operations, upgrade progress and interrupted transactions. CI may
skip duplicate vet in prepared race shards only because its required ordinary
Go job vets the same package set. Standalone race commands retain vet by default.

RPS matching probes for three unexpired queue entries before acquiring the
writer. Ranking expiry probes for due, applied facts; both paths reselect and
validate work in their original writer transactions. Later queue arrivals are
handled on the next pass. Held-writer and concurrent maintenance-change tests
cover empty passes and the read-to-write boundary; matching cancellation,
rollback and exact ranking expiry remain covered separately. Measure reader
waiting alongside writer savings when evaluating this change under load.

Connection-store tests also reuse a closed schema image, retaining the exact
test DDL. Each fixture opens its own private file with foreign keys enabled and
an in-memory journal. The cache stores bytes, not a live database handle or a
temporary path whose owner may finish first. Isolation and rollback regressions
cover use after the image builder's temporary directory has been removed.

CI timing updates must identify the successful measured suite and use each
command's own test interval; report unrelated failures in its workflow separately.
Separate upgrade checks must not overwrite ordinary package timings. Existing
per-package group caps can separate long race matrices without
adding runners or workers. Evaluate the longest scheduled group, command count
and cold fixture cost, not only equal shard weights. A scheduling simulation is
an estimate until a later authorized CI run measures the changed layout. Exact
serial exclusions retain ordinary coverage, and the live catalog continues to
include new tests even when no historical weight exists.

Independent rollback scenarios may use separate top-level tests so the existing
planner can distribute them across shards. Each must keep its own database,
vault, cleanup and complete rollback/retry assertions; splitting does not add
in-process parallelism. Schema33 partial DDL, target mismatch, index cancellation
and pre-commit cancellation follow this arrangement. Schema37 success, partial
DDL, target mismatch and pre-commit cancellation also run independently, with
all four retained in race. Their former combined command reached its 30-minute
deadline while building the fourth fixture; the deadline remains unchanged.
Initial per-scenario weights are conservative estimates until separately
measured, and the complete data-preservation and retry assertions remain.
