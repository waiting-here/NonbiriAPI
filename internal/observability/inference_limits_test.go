package observability

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

func TestBeforeAttempt429RequiresFinalPlatformResponse(t *testing.T) {
	p := NewPerformance()
	for _, mode := range []string{"concurrency", "missing", "future", "unknown-code", "anonymous", "attempted", "upstream", "untrusted", "late", "replaced", "no-status"} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := r.Context()
			if mode != "anonymous" {
				MarkInferenceIdentity(ctx)
			}
			if mode != "missing" {
				MarkInferenceConcurrencyDenial(ctx)
			}
			switch mode {
			case "future":
				MarkInferenceRPMDenial(ctx, ratelimit.RPMReason(255))
			case "unknown-code":
				httperr.ReportErrorSource(w, 429, httperr.SourcePlatform, "private-code")
				w.WriteHeader(429)
				return
			case "attempted":
				MarkInferenceAttempt(ctx, 0)
			case "upstream":
				MarkInferenceAttempt(ctx, 0)
				httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "private-body"), 429)
				return
			case "untrusted":
				w.Header().Set("X-Error-Source", "platform")
				w.WriteHeader(429)
			case "late":
				w.WriteHeader(200)
			case "replaced":
				w = refusedRejectionWriter{w}
			case "no-status":
				return
			}
			httperr.WriteError(w, httperr.New(httperr.CodeRateLimited, "private-user_rpm"))
			MarkInferenceRPMDenial(ctx, ratelimit.RPMGlobalLimit)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint+"?private-input", nil))
	}
	got := p.Drain()[0].Chat
	want := InferenceResponses{Total: 8, BeforeAttempt: 4, BeforeIdentity: 1, AfterAttempt: 1, Upstream: 1, Unclassified: 1}
	if got == nil || got.Responses[429] == nil || *got.Responses[429] != want ||
		!maps.Equal(got.BeforeAttempt429, map[string]int64{"user_concurrency": 1, "other": 3}) ||
		!maps.Equal(got.BeforeAttempt503, map[string]int64{"service_unavailable": 1}) || got.NoStatus != 1 {
		t.Fatalf("unexpected final response attribution: %+v", got)
	}
	data, err := json.Marshal(got)
	if err != nil || strings.Contains(string(data), "private-") {
		t.Fatalf("untrusted limit detail: %s, %v", data, err)
	}
}

func TestBeforeAttempt429SeparatesRoutesAndWindows(t *testing.T) {
	p := NewPerformance()
	for _, path := range []string{chatEndpoint, embeddingsPath, imageGenerationsPath, "/v1/models"} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := r.Context()
			MarkInferenceIdentity(ctx)
			switch path {
			case chatEndpoint:
				MarkInferenceModelDenial(ctx, requestattempt.AdmissionMixed)
			case embeddingsPath:
				MarkInferenceModelDenial(ctx, requestattempt.AdmissionBoth)
			case imageGenerationsPath:
				MarkInferenceModelDenial(ctx, requestattempt.AdmissionCause("private-binding"))
			default:
				MarkInferenceModelDenial(ctx, requestattempt.AdmissionCooldown)
			}
			httperr.WriteError(w, httperr.New(httperr.CodeRateLimited, "denied"))
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
	}
	seen := make(map[string]int64)
	for _, row := range p.Drain() {
		for _, field := range []*InferencePerformance{row.Chat, row.Embeddings, row.ImageGenerations} {
			if field == nil {
				continue
			}
			for reason, count := range field.BeforeAttempt429 {
				seen[row.Route+"."+reason] += count
			}
		}
	}
	if !maps.Equal(seen, map[string]int64{
		chatEndpoint + ".mixed_admission":       1,
		embeddingsPath + ".key_concurrency_rpm": 1,
		imageGenerationsPath + ".other":         1,
	}) {
		t.Fatal(seen)
	}
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceIdentity(r.Context())
		w.WriteHeader(200)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint, nil))
	if got := p.Drain()[0].Chat.BeforeAttempt429; got != nil {
		t.Fatalf("previous limit survived drain: %v", got)
	}
}
