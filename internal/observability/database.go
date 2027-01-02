package observability

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"time"
)

// Context attaches the same bounded observer to background work.
func (p *Performance) Context(ctx context.Context) context.Context {
	return context.WithValue(ctx, performanceContextKey{}, p)
}

func databaseOperation(operation string) bool {
	switch operation {
	case "session", "session_read", "catalog", "catalog_check", "personal_models", "charity_models", "charity_capability", "fishing_cleanup", "donation_expiry",
		"gacha_action", "reward_redemption", "lake_checkpoint", "lake_mutation", "lake_profile", "lake_recovery", "lake_retention",
		"claim_accept", "claim_prepare", "claim_release", "claim_attempt", "claim_complete", "claim_batch", "claim_response_headers",
		"charity_snapshot", "charity_snapshot_expiry", "claim_dispatch", "claim_response_start",
		"fishing_rank_single", "fishing_rank_recent_single", "fishing_rank_total",
		"fishing_settle", "reward_delivery", "activities_projection", "activities_publish",
		"lifecycle_recovery", "lifecycle_retention", "lifecycle_checkpoint", "legal_hold_expiry", "legal_hold_retention":
		return true
	default:
		return false
	}
}

// DatabasePhase measures a fixed subphase within an operation. Subphases may
// overlap their parent transaction and must not be added to transaction time.
func DatabasePhase(ctx context.Context, operation, phase string) func(error) {
	switch phase {
	case "prepare", "authorize", "config", "read", "rules", "encode", "write", "commit", "projection", "idempotency", "activity", "queue", "execute", "capacity", "current_cast", "decode", "expire", "insert":
		return databaseTimer(ctx, "phase."+phase, operation)
	default:
		return func(error) {}
	}
}

// LogReadPhase separates pool acquisition, authorization and query work.
// Labels never include a filter, model name, account or SQL text.
func LogReadPhase(ctx context.Context, role, phase string) func(error) {
	switch role {
	case "user", "admin", "steward", "steward_precheck":
	default:
		return func(error) {}
	}
	switch phase {
	case "acquire", "authorize", "models", "count", "rows", "ids", "projection":
		return logPhaseTimer(ctx, "log_read."+role+"."+phase)
	default:
		return func(error) {}
	}
}

// CompletionStage records bounded scheduler stages. Batch-size and overflow
// rows are event counts; queue, connection and transaction times overlap.
func CompletionStage(ctx context.Context, stage string) func(error) {
	switch stage {
	case "batch_1", "batch_2", "batch_3", "batch_4", "overflow", "fallback", "close", "hold_budget":
		return boundedOperationTimer(ctx, "completion."+stage)
	default:
		return func(error) {}
	}
}

// RiskScanStage measures work inside a scan worker's write transaction.
// Never use scan identifiers, filter values or source data as metric labels.
func RiskScanStage(ctx context.Context, kind, stage string) func(error) {
	if kind == "" && stage == "expiry" {
		return boundedOperationTimer(ctx, "risk_scan.expiry")
	}
	switch kind {
	case "user_ips", "shared_ips", "users", "client_hits":
		switch stage {
		case "next", "group", "checkpoint":
			return boundedOperationTimer(ctx, "risk_scan."+kind+"."+stage)
		}
	}
	return func(error) {}
}

// DatabaseOperation measures a whole operation, including any pool waits and
// multiple transactions. It is distinct from connection-holding time.
func DatabaseOperation(ctx context.Context, operation string) func(error) {
	return databaseTimer(ctx, "operation", operation)
}

func databaseTimer(ctx context.Context, phase, operation string) func(error) {
	if !databaseOperation(operation) {
		return func(error) {}
	}
	return boundedOperationTimer(ctx, phase+"."+operation)
}

// LifecycleStage measures a complete domain pass, including pool waits and
// multiple batches. Its fixed labels must not be treated as transaction holds.
func LifecycleStage(ctx context.Context, phase, domain string) func(error) {
	if phase != "recovery" && phase != "retention" || !lifecycleDomain(domain) {
		return func(error) {}
	}
	return boundedOperationTimer(ctx, "operation.lifecycle_"+phase+"."+domain)
}

func lifecycleDomain(domain string) bool {
	switch domain {
	case "personal_automation", "idempotency", "discovery", "claims", "thursday", "reports",
		"fishing", "linklink", "rps", "bidding", "likes", "steadycatch", "bluewhale", "gwent", "blackjack",
		"donations", "fat_fish", "secrets", "governance", "charity_routing", "continuity",
		"sessions", "request_logs", "audits", "observability", "risk_audit", "issues",
		"charity", "request_adaptation", "ledger", "legal_holds", "inactivity", "image_activity", "lake_notes", "gacha":
		return true
	default:
		return false
	}
}

// RetentionTimer counts a domain once per sweep. Its batches run serially
// with gaps for other domains and recovery work.
type RetentionTimer struct{ elapsed time.Duration }

func (timer *RetentionTimer) Begin(ctx context.Context, domain string) func(batch RetentionBatch, more bool, err error) {
	if ctx == nil || !lifecycleDomain(domain) {
		return func(RetentionBatch, bool, error) {}
	}
	p, _ := ctx.Value(performanceContextKey{}).(*Performance)
	if p == nil {
		return func(RetentionBatch, bool, error) {}
	}
	key := performanceKey{"operation.lifecycle_retention." + domain, ""}
	started := time.Now()
	finish := p.beginSample(key)
	var once sync.Once
	return func(batch RetentionBatch, more bool, err error) {
		once.Do(func() {
			timer.elapsed += time.Since(started)
			if more && err == nil {
				// Close just the active interval, including its contribution
				// to this reporting window. The final batch owns the sample.
				p.mu.Lock()
				s := p.series[key]
				s.accrue(time.Now())
				s.active--
				s.addRetention(batch)
				p.mu.Unlock()
				return
			}
			canceled := ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
			finish(timer.elapsed, 0, performanceResult{
				retention: &batch, failed: err != nil && !canceled, canceled: canceled,
			})
			timer.elapsed = 0
		})
	}
}

func boundedOperationTimer(ctx context.Context, label string) func(error) {
	if ctx == nil {
		return func(error) {}
	}
	p, _ := ctx.Value(performanceContextKey{}).(*Performance)
	if p == nil {
		return func(error) {}
	}
	started := time.Now()
	finish := p.begin(performanceKey{label, ""})
	var once sync.Once
	return func(err error) {
		once.Do(func() {
			canceled := ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
			finish(time.Since(started), 0, err != nil && !canceled, canceled)
		})
	}
}

// BeginMeasuredTx measures pool acquisition independently of transaction work.
// Call finish with the operation's result after commit, or defer it on errors.
// It rolls back an unfinished transaction and always returns its connection.
// Finish before any follow-up operation that needs a connection from the same pool.
func BeginMeasuredTx(ctx context.Context, database *sql.DB, options *sql.TxOptions, operation string) (*sql.Tx, func(error), error) {
	if databaseOperation(operation) {
		ctx = context.WithValue(ctx, connectionRootKey{}, "operation."+operation)
	}
	acquired := databaseTimer(ctx, "connection", operation)
	conn, err := database.Conn(ctx)
	acquired(err)
	if err != nil {
		return nil, func(error) {}, err
	}
	worked := databaseTimer(ctx, "transaction", operation)
	tx, err := conn.BeginTx(ctx, options)
	if err != nil {
		_ = conn.Close()
		worked(err)
		return nil, func(error) {}, err
	}
	var once sync.Once
	finish := func(result error) {
		once.Do(func() {
			_ = tx.Rollback()
			_ = conn.Close()
			worked(result)
		})
	}
	return tx, finish, nil
}
