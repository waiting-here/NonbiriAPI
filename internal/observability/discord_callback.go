package observability

import (
	"context"
	"net/http"
	"sync/atomic"
)

// DiscordCallbackStep identifies where a callback became unavailable. The
// callback is shared by sign-in and elevation. Never distinguish individuals,
// authorization decisions or the existence of an account in these counters.
type DiscordCallbackStep uint8

const (
	DiscordStateCheck DiscordCallbackStep = iota + 1
	DiscordExchange
	DiscordToken
	DiscordIdentity
	DiscordAccountRead
	DiscordConfiguration
	DiscordSession
)

type discordCallbackKey struct{}
type discordCallbackSample struct {
	pending    atomic.Pointer[string]
	atResponse string
}

// MarkDiscordCallbackFailure keeps the first specific failure, so the
// provider's classification takes precedence over a generic exchange error.
// Only the outer writer can confirm a 503. No status or free text is retained.
func MarkDiscordCallbackFailure(ctx context.Context, step DiscordCallbackStep, status int) {
	sample, _ := ctx.Value(discordCallbackKey{}).(*discordCallbackSample)
	if sample == nil || sample.pending.Load() != nil {
		return
	}
	bucket := discordCallbackBucket(step, status)
	sample.pending.CompareAndSwap(nil, &bucket)
}

func discordCallbackBucket(step DiscordCallbackStep, status int) string {
	switch step {
	case DiscordStateCheck:
		return "state_check"
	case DiscordExchange:
		return "exchange"
	case DiscordAccountRead:
		return "account_read"
	case DiscordConfiguration:
		return "configuration"
	case DiscordSession:
		return "session"
	case DiscordToken, DiscordIdentity:
		prefix := "token."
		if step == DiscordIdentity {
			prefix = "identity."
		}
		switch {
		case status == 0:
			return prefix + "no_status"
		case status == http.StatusTooManyRequests:
			return prefix + "rate_limited"
		case status >= 500 && status < 600:
			return prefix + "server_error"
		case status == http.StatusOK:
			return prefix + "unreadable"
		default:
			return prefix + "other_status"
		}
	default:
		return "unclassified"
	}
}
