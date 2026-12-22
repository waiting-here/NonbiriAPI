package app

import (
	"context"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/adminapi"
	"github.com/waiting-here/NonbiriAPI/internal/auth"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/clientguard"
	"github.com/waiting-here/NonbiriAPI/internal/creditfund"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/economyaudit"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/flowcontrol"
	"github.com/waiting-here/NonbiriAPI/internal/headerfacts"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
	"github.com/waiting-here/NonbiriAPI/internal/logapi"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/riskaudit"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

// Runtime observers are installed before admission opens and share the existing
// request identity. They never create a second request or consume an API quota.
type auditRuntime struct {
	observations   *observability.Repository
	diagnostics    *observability.DiagnosticReader
	pressure       *observability.PressureMonitor
	risk           *riskaudit.Repository
	collector      *riskaudit.Collector
	economy        *economyaudit.Service
	fund           *creditfund.Service
	access         *observability.AccessObserver
	flow           *flowcontrol.Controller
	outbound       *egress.Stack
	configMu       sync.Mutex
	configRevision int64
	cancel         context.CancelFunc
	workers        sync.WaitGroup
	closeOnce      sync.Once
	closeErr       error
}

func newAuditRuntime(ctx context.Context, store *db.Store, vault *secret.Vault, authorizer *roleFinalTxAuthorizer) (*auditRuntime, error) {
	a := &auditRuntime{}
	var err error
	a.observations, err = observability.NewRepository(store.DB())
	if err != nil {
		return nil, err
	}
	a.diagnostics, err = observability.NewDiagnosticReader(observability.DiagnosticReaderConfig{Database: store.ReadDB(), FinalAuth: authorizer})
	if err != nil {
		return nil, err
	}
	a.risk, err = riskaudit.NewRepository(store.DB(), riskaudit.RepositoryOptions{
		ReadDB:        store.ReadDB(),
		FinalAuth:     authorizer,
		ConfigChanged: func(config riskaudit.Config) { a.collector.ApplyConfig(config) },
	})
	if err != nil {
		return nil, err
	}
	config, err := a.risk.CurrentConfig(ctx)
	if err != nil {
		return nil, err
	}
	a.collector, err = riskaudit.NewCollector(a.risk, riskaudit.CollectorOptions{Config: config, Boundary: func() {
		if a.flow != nil {
			a.flow.ObserveAuditBoundary()
		}
	}})
	if err != nil {
		return nil, err
	}
	a.fund = creditfund.New(store.DB(), store.ReadDB(), authorizer)
	a.economy, err = economyaudit.New(economyaudit.Config{Database: store.DB(), ReadDatabase: store.ReadDB(), FinalAuth: authorizer, CursorKeys: vault})
	if err != nil {
		return nil, err
	}
	a.pressure, err = observability.NewPressureMonitor(ctx, store.DB(), func() observability.PressureReading {
		rpm, rpmPeak, rpmLimit := a.flow.SampleGlobalRPM()
		concurrency, concurrencyPeak, concurrencyLimit := a.outbound.SampleGlobalConcurrency()
		return observability.PressureReading{RPM: rpm, RPMIntervalPeak: rpmPeak, RPMLimit: rpmLimit,
			Concurrency: concurrency, ConcurrencyIntervalPeak: concurrencyPeak, ConcurrencyLimit: concurrencyLimit}
	})
	if err != nil {
		return nil, err
	}
	return a, nil
}

func (a *auditRuntime) attachAccess(repository *resources.Repository) error {
	var err error
	a.access, err = observability.NewAccessObserver(a.observations, func(ctx context.Context, key string) (observability.AccessIdentity, error) {
		identity, err := repository.ResolveCallerKey(ctx, key)
		return observability.AccessIdentity{UserID: identity.UserID, Generation: identity.Generation}, err
	})
	return err
}

func (a *auditRuntime) classify(ctx context.Context, userID int64, kind string) {
	a.collector.Bind(requestattempt.CurrentID(ctx), userID, kind)
}

func (a *auditRuntime) configurationChanged(change adminapi.SiteConfigCommit) {
	a.configMu.Lock()
	defer a.configMu.Unlock()
	if change.Revision <= a.configRevision {
		return
	}
	if a.flow != nil {
		global, _ := strconv.Atoi(change.Values[adminapi.KeyGlobalRPM])
		user, _ := strconv.Atoi(change.Values[adminapi.KeyGlobalRPMPerUser])
		charity, _ := strconv.Atoi(change.Values[adminapi.KeyDefaultRPMPerUser])
		lightCharity, _ := strconv.Atoi(change.Values[adminapi.KeyDefaultLightRPMPerUser])
		_ = a.flow.SetLimits(ratelimit.RPMLimits{GlobalLimit: global, PerUserLimit: user, CharityPerUserLimit: charity, LightCharityPerUserLimit: lightCharity})
	}
	if a.outbound != nil {
		// Both values come from the snapshot validated before this commit.
		global, _ := strconv.Atoi(change.Values[egress.GlobalConcurrencyConfigKey])
		endpoint, _ := strconv.Atoi(change.Values[egress.PerEndpointConcurrencyConfigKey])
		_ = a.outbound.SetConcurrencyLimits(egress.ConcurrencyLimits{Global: global, PerEndpoint: endpoint})
	}
	a.configRevision = change.Revision
}

// Wrap belongs inside the host/proxy validation boundary. CaptureSource reads
// the already validated effective address and bounded, allowlisted headers.
func (a *auditRuntime) Wrap(next http.Handler) http.Handler {
	observed := a.access.Wrap(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := observability.WithSource(headerfacts.WithRequest(r.Context(), r), observability.CaptureSource(r))
		observed.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *auditRuntime) Start(parent context.Context) {
	ctx, cancel := context.WithCancel(parent)
	a.cancel = cancel
	a.workers.Add(4)
	go func() { defer a.workers.Done(); a.fund.Run(observability.WorkerContext(ctx, "credit_fund")) }()
	go func() { defer a.workers.Done(); a.collector.Run(observability.WorkerContext(ctx, "risk_collection")) }()
	go func() { defer a.workers.Done(); a.economy.Run(observability.WorkerContext(ctx, "economy_audit")) }()
	go func() { defer a.workers.Done(); a.risk.RunScans(observability.WorkerContext(ctx, "risk_scans")) }()
	if a.pressure != nil {
		a.workers.Add(1)
		go func() { defer a.workers.Done(); a.pressure.Run(observability.WorkerContext(ctx, "pressure")) }()
	}
}

func (a *auditRuntime) Close() error {
	if a == nil {
		return nil
	}
	a.closeOnce.Do(func() {
		if a.cancel != nil {
			a.cancel()
		}
		a.workers.Wait()
		if a.access != nil {
			a.closeErr = a.access.Close()
		}
	})
	return a.closeErr
}

func (a *auditRuntime) registerRoutes(runtime *auth.Runtime, logs *logapi.Repository, authorizer *roleFinalTxAuthorizer) error {
	if a.pressure != nil {
		if err := logapi.RegisterAdminPressureRoute(runtime, logs, authorizer, a.pressure); err != nil {
			return err
		}
		if err := logapi.RegisterStewardPressureRoute(runtime, logs, authorizer, a.pressure); err != nil {
			return err
		}
	}
	for _, register := range []func() error{
		func() error { return logapi.RegisterAdminDiagnosticRoutes(runtime, logs, authorizer) },
		func() error { return logapi.RegisterStewardDiagnosticRoutes(runtime, logs, authorizer) },
		func() error {
			return observability.RegisterAdminIndependentDiagnosticRoutes(independentDiagnosticRegistrar{runtime}, a.diagnostics)
		},
		func() error {
			return observability.RegisterStewardIndependentDiagnosticRoutes(independentDiagnosticRegistrar{runtime}, a.diagnostics)
		},
		func() error { return riskaudit.RegisterAdminRoutes(runtime, a.risk) },
		func() error { return riskaudit.RegisterStewardRoutes(runtime, a.risk) },
		func() error { return economyaudit.RegisterRoutes(economyRouteRegistrar{runtime}, a.economy) },
		func() error {
			register := economyRouteRegistrar{runtime}
			for _, method := range []string{http.MethodGet, http.MethodPost} {
				if err := register.RegisterAdminRoute(method, creditfund.Route, func(w http.ResponseWriter, r *http.Request, p economyaudit.AdminPrincipal) {
					a.fund.ServeAdmin(w, r, p.UserID)
				}); err != nil {
					return err
				}
			}
			return nil
		},
	} {
		if err := register(); err != nil {
			return err
		}
	}
	return nil
}

type economyRouteRegistrar struct{ runtime *auth.Runtime }

type independentDiagnosticRegistrar struct{ runtime *auth.Runtime }

func (r independentDiagnosticRegistrar) wrap(handler observability.AuthorizedDiagnosticHandler, kind authz.ActorKind) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		actor, ok := auth.ActorFromContext(request.Context())
		if !ok || actor.Kind != kind {
			httperr.WriteError(w, httperr.New(httperr.CodeForbidden, "session required"))
			return
		}
		handler(w, request, observability.DiagnosticPrincipal{UserID: actor.UserID})
	})
}

func (r independentDiagnosticRegistrar) RegisterAdminRoute(method, path string, handler observability.AuthorizedDiagnosticHandler) error {
	return r.runtime.RegisterAdminRoute(method, path, r.wrap(handler, authz.ActorAdminSession))
}

func (r independentDiagnosticRegistrar) RegisterUserRoute(method, path string, handler observability.AuthorizedDiagnosticHandler) error {
	wrapped := r.wrap(handler, authz.ActorUserSession)
	return r.runtime.RegisterUserRoute(method, path, func(w http.ResponseWriter, request *http.Request, _ resources.UserPrincipal) {
		wrapped.ServeHTTP(w, request)
	})
}

func (r economyRouteRegistrar) RegisterAdminRoute(method, path string, handler economyaudit.AuthorizedAdminHandler) error {
	return r.runtime.RegisterAdminRoute(method, path, http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		actor, ok := auth.ActorFromContext(request.Context())
		if !ok || actor.Kind != authz.ActorAdminSession {
			httperr.WriteError(w, httperr.New(httperr.CodeForbidden, "administrator session required"))
			return
		}
		handler(w, request, economyaudit.AdminPrincipal{UserID: actor.UserID})
	}))
}

type diagnosticRetention struct{ repository *observability.Repository }

func (r diagnosticRetention) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	result, err := r.repository.Retain(ctx, now, limit, deadline, nil)
	return lifecycle.WorkResult{Processed: result.Processed, More: result.More}, err
}

type riskRetention struct {
	repository  *riskaudit.Repository
	clientGuard *clientguard.Service
}

func (r riskRetention) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	bounded, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	result, err := r.repository.CleanupBatch(bounded, time.Unix(now, 0), limit)
	work := lifecycle.WorkResult{Processed: result.Processed, More: result.More}
	if err != nil || r.clientGuard == nil {
		return work, err
	}
	remaining := limit - result.Processed
	if remaining <= 0 {
		work.More = true
		return work, nil
	}
	count, err := r.clientGuard.CleanupReceiptsBatch(bounded, now, remaining)
	work.Processed += count
	work.More = work.More || count == remaining
	return work, err
}

var _ lifecycle.RetentionAdapter = diagnosticRetention{}
var _ lifecycle.RetentionAdapter = riskRetention{}
