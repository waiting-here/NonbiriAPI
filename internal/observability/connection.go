package observability

import (
	"context"
	"errors"
	"sync"
	"time"
)

type connectionRootKey struct{}

// RetentionWriterContext distinguishes actual connection holds from a full
// retention pass. Terminal requests share the ledger pass. A more specific
// measured transaction inside an adapter still supplies its own label.
func RetentionWriterContext(ctx context.Context, domain string) context.Context {
	if ctx == nil || (!lifecycleDomain(domain) && domain != "terminal_requests") {
		return ctx
	}
	return context.WithValue(ctx, connectionRootKey{}, "retention."+domain)
}

// WorkerContext marks only known jobs. The driver observes the actual
// checkout and return, including work that never opens a transaction.
// More specific measured operations and retention domains take precedence.
func WorkerContext(ctx context.Context, job string) context.Context {
	switch job {
	case "startup", "lifecycle", "management_cleanup", "rankings", "discord_access", "return_alerts",
		"access_log", "risk_collection", "risk_scans", "credit_fund", "economy_audit", "pressure",
		"foraging", "rewards", "images", "inactivity", "abuse_windows",
		"assistant", "assistant_requests", "game", "game.fishing", "game.rps", "game.linklink",
		"game.bidding", "game.blackjack", "game.likes", "game.gwent", "game.bluewhale",
		"game.steadycatch", "game.lakenotes":
		return context.WithValue(ctx, connectionRootKey{}, "worker."+job)
	default:
		return ctx
	}
}

// StartConnectionSpan observes actual writer occupancy independently of whether
// the caller opted into a measured transaction. Phases overlap the hold span.
// Only private, preclassified context values can produce a root label.
func (p *Performance) StartConnectionSpan(ctx context.Context, kind string) func(error) {
	switch kind {
	case "hold", "transaction", "commit", "rollback", "rows", "exec", "prepare", "ping":
	default:
		return func(error) {}
	}
	root, _ := ctx.Value(connectionRootKey{}).(string)
	if root == "" {
		root = "unclassified"
	}
	started := time.Now()
	finish := p.begin(performanceKey{"occupancy." + kind + "." + root, ""})
	var once sync.Once
	return func(err error) {
		once.Do(func() {
			canceled := ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
			finish(time.Since(started), 0, err != nil && !canceled, canceled)
		})
	}
}
