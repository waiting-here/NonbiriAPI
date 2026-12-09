package charity

import (
	"bytes"
	"database/sql"
	"errors"
	"strconv"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/logapi"
	"github.com/waiting-here/NonbiriAPI/internal/logapi/logtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

func googleOverloadOutcome() claim.AttemptOutcome {
	c := upstreamerror.Context{CharityCall: true, GoogleAPI: true, ContainsSecret: func([]byte) bool { return false }}
	d := c.Parse([]byte(`{"error":{"code":503,"status":"UNAVAILABLE","message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."}}`))
	return claim.AttemptOutcome{Kind: claim.ResultResponse, UpstreamStatus: 503, UpstreamCode: d.Code(), TemporaryBackoff: d.TemporaryBackoff(), FailureOrigin: contract.OriginUpstreamResponse, StreakDisposition: contract.StreakUpstreamFailure}
}

func TestGoogleOverloadCooldownPreservesStreakAndRecovers(t *testing.T) {
	e := newBackoffEnv(t)
	h, _ := e.dispatch(t)
	e.seedServiceStreak(t, h, 2)
	now := e.clock.Load()
	pending, err := e.rail.Claim(t.Context(), e.retryClaimInput(t, e.request(t, e.tokenModel).ID))
	if err != nil {
		t.Fatal(err)
	}
	outcome := googleOverloadOutcome()
	e.complete(t, h, outcome)
	e.clock.Add(10)
	e.complete(t, h, outcome)
	var streak []byte
	var until int64
	var disabled bool
	if err := e.store.DB().QueryRow("SELECT failure_streak,failure_disabled,retry_after_until FROM donation_service_health WHERE id=?", e.serviceHealthID(t, h)).Scan(&streak, &disabled, &until); err != nil {
		t.Fatal(err)
	}
	assertU128(t, streak, 2, "overload preserves previous failures")
	if disabled || until != now+60 {
		t.Fatal("wrong cooldown or disabled state", disabled, until)
	}
	e.assertAttemptBackoff(t, h, "google_model_overloaded", "service", "", now+60)
	if _, err := e.rail.TakeForDispatch(t.Context(), pending); !errors.Is(err, claim.ErrKeyRateLimited) {
		t.Fatal("pending dispatch ignored cooldown", err)
	}
	if _, err := e.rail.Claim(t.Context(), e.retryClaimInput(t, e.request(t, e.tokenModel).ID)); !errors.Is(err, claim.ErrKeyRateLimited) {
		t.Fatal("new dispatch ignored cooldown", err)
	}
	var disposition, origin string
	var charge, starts int
	if err := e.store.DB().QueryRow("SELECT streak_disposition,failure_origin,price_actual_milli FROM donation_usage_reservations WHERE claim_id=?", h.ClaimID()).Scan(&disposition, &origin, &charge); err != nil {
		t.Fatal(err)
	}
	if err := e.store.DB().QueryRow("SELECT count(*) FROM dispatch_response_starts WHERE claim_id=?", h.ClaimID()).Scan(&starts); err != nil {
		t.Fatal(err)
	}
	if disposition != "neutral" || origin != "upstream_response" || charge != 0 || starts != 0 {
		t.Fatal("error origin/billing changed", disposition, origin, charge, starts)
	}
	e.clock.Store(now + 60)
	grant, err := e.rail.TakeForDispatch(t.Context(), pending)
	if err != nil {
		t.Fatal("cooldown did not expire", err)
	}
	grant.Clear()
	e.complete(t, pending, claim.AttemptOutcome{Kind: claim.ResultResponse, UpstreamStatus: 200, ProtocolSuccess: true, StreakDisposition: contract.StreakSuccess, FailureOrigin: contract.OriginNone})
	if err := e.store.DB().QueryRow("SELECT failure_streak FROM donation_service_health WHERE id=?", e.serviceHealthID(t, pending)).Scan(&streak); err != nil {
		t.Fatal(err)
	}
	assertU128(t, streak, 0, "later upstream success resets streak")
	// Reopen the management detail after recovery. It must describe both calls
	// as they happened, regardless of today's availability and streak.
	keys, err := secret.New(bytes.Repeat([]byte{charityTestMasterKeyByte}, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	defer keys.Close()
	logs, err := logapi.NewRepositoryWithReader(e.store.DB(), e.store.ReadDB(), keys, logtest.Admin(t, e.store.DB()))
	if err != nil {
		t.Fatal(err)
	}
	read := func(handle claim.Handle) *logapi.AttemptHealthImpact {
		t.Helper()
		detail, err := logs.GetAdmin(t.Context(), handle.RequestID(), logapi.AttemptFilter{})
		if err != nil || len(detail.Attempts.Data) != 1 {
			t.Fatalf("read settled attempt: %v, rows = %d", err, len(detail.Attempts.Data))
		}
		a := detail.Attempts.Data[0]
		if a.HealthImpact == nil || a.FailureDisablement != nil {
			t.Fatalf("health = %+v, disablement = %+v", a.HealthImpact, a.FailureDisablement)
		}
		return a.HealthImpact
	}
	old, success := read(h), read(pending)
	if old.StreakEffect != "unchanged" || old.StreakBefore != "2" || old.StreakAfter != "2" ||
		old.Backoff == nil || old.Backoff.Reason != "google_model_overloaded" || old.Backoff.Scope != "service" ||
		old.Backoff.RetryAt != now+60 || old.Backoff.ObservedOnly {
		t.Fatalf("original overload in management log: %+v, wait = %+v", old, old.Backoff)
	}
	if success.StreakEffect != "reset" || success.StreakBefore != "2" || success.StreakAfter != "0" || success.Backoff != nil {
		t.Fatalf("subsequent success in management log: %+v", success)
	}
}

func TestGoogleOverloadPrefersEveryValidHeaderHint(t *testing.T) {
	for _, delay := range []int64{-1, 0, 20, 120} {
		t.Run(strconv.FormatInt(delay, 10), func(t *testing.T) {
			e := newBackoffEnv(t)
			h, _ := e.dispatch(t)
			e.seedServiceStreak(t, h, 2)
			now := e.clock.Load()
			if err := e.rail.ObserveResponseHeaders(t.Context(), h, contract.ResponseObservation{HasRetryAfter: true, Status: 503, ObservedAt: now, RateLimitedUntil: now + delay}); err != nil {
				t.Fatal(err)
			}
			e.complete(t, h, googleOverloadOutcome())
			var until sql.NullInt64
			var streak []byte
			if err := e.store.DB().QueryRow("SELECT retry_after_until,failure_streak FROM donation_service_health WHERE id=?", e.serviceHealthID(t, h)).Scan(&until, &streak); err != nil {
				t.Fatal(err)
			}
			if until.Valid != (delay > 0) || until.Valid && until.Int64 != now+delay {
				t.Fatal("body fallback replaced header", until, delay)
			}
			if delay > 0 {
				e.assertAttemptBackoff(t, h, "retry_header", "service", "", now+delay)
			} else {
				e.assertAttemptBackoff(t, h, "", "", "", 0)
			}
			assertU128(t, streak, 2, "header priority keeps failure neutral")
		})
	}
}

func TestOrdinary503StillIncrementsFailures(t *testing.T) {
	e := newBackoffEnv(t)
	h, _ := e.dispatch(t)
	e.seedServiceStreak(t, h, 2)
	outcome := googleOverloadOutcome()
	outcome.TemporaryBackoff = upstreamerror.TemporaryBackoff{}
	e.complete(t, h, outcome)
	var streak []byte
	var until sql.NullInt64
	if err := e.store.DB().QueryRow("SELECT failure_streak,retry_after_until FROM donation_service_health WHERE id=?", e.serviceHealthID(t, h)).Scan(&streak, &until); err != nil {
		t.Fatal(err)
	}
	assertU128(t, streak, 3, "ordinary 503 remains a failure")
	if until.Valid {
		t.Fatal("ordinary 503 gained cooldown")
	}
	e.assertAttemptBackoff(t, h, "", "", "", 0)
}
