package forward

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

const samplingChat = `"messages":[{"role":"user","content":"compare the two planets"}],"max_tokens":96`
const samplingPenalties = `"presence_penalty":0,"frequency_penalty":0.37`

func samplingCandidate(c RouteCandidate) RouteCandidate {
	c.ConnectorType = contract.TypeAnthropicCompatible
	c.UpstreamModelID = "claude-sonnet-4-5"
	return c
}

func TestOptionalSamplingPrefersFullRequestAcrossBindings(t *testing.T) {
	for _, charity := range []bool{false, true} {
		for _, route := range []string{"first", "second", "another-binding", "only-lossy", "provider-refusal"} {
			name := "personal"
			if charity {
				name = "charity"
			}
			t.Run(name+"/"+route, func(t *testing.T) {
				f := newServiceFixture(t, nil)
				f.personal.preflight.AutoIgnoreUnsupportedParameters = true
				f.personal.snapshot.PersonalPreflight = f.personal.preflight
				f.charity.autoIgnore = true
				full, model := f.personal.snapshot.Candidates[0], "provider/model"
				if charity {
					full, model = f.charity.snapshot.Candidates[0], "[公益]care/model"
				}
				full.BindingID = 1
				lossy := samplingCandidate(full)
				lossy.EndpointKeyID++
				if charity {
					lossy.DonationKeyID++
				}
				if route == "another-binding" {
					full.BindingID = 2
				}
				candidates := []RouteCandidate{lossy, full}
				if route == "first" {
					candidates = []RouteCandidate{full, lossy}
				}
				want := full
				if route == "only-lossy" {
					candidates = candidates[:1]
					want = lossy
				}
				if charity {
					f.charity.snapshot.Candidates = candidates
				} else {
					f.personal.snapshot.Candidates = candidates
				}
				f.addDispatch(want)
				attempt := func(_ context.Context, in connector.AttemptInput) contract.AttemptResult {
					for k, v := range map[string]string{"presence_penalty": "0", "frequency_penalty": "0.37", "max_tokens": "96", "temperature": "0.12500000000000000001"} {
						raw, exists := in.Ingress.RawField(k)
						keep := want.EndpointKeyID == full.EndpointKeyID || !strings.HasSuffix(k, "_penalty")
						if exists != keep || exists && string(raw) != v {
							t.Errorf("sent %s = %s", k, raw)
						}
					}
					if route == "provider-refusal" {
						return contract.AttemptResult{UpstreamStatus: 400, ClientStatus: 400, Failure: contract.FailureUpstream}
					}
					return contract.AttemptResult{Success: true, Committed: true, UpstreamStatus: 200, ClientStatus: 200, Usage: contract.Usage{Present: true}}
				}
				f.openAI.attempt, f.anthropic.attempt = attempt, attempt
				raw := `{"model":"` + model + `",` + samplingChat + `,` + samplingPenalties + `,"temperature":0.12500000000000000001}`
				request := decodeChatForTest(t, raw)
				r := httptest.NewRecorder()
				f.service.Chat(context.Background(), r, 1, request, []byte(raw), "application/json", "en")
				if (r.Code == 200) != (route != "provider-refusal") || f.openAI.calls+f.anthropic.calls != 1 || len(f.claims.claims) != 1 || f.claims.claims[0].Candidate.EndpointKeyID != want.EndpointKeyID || len(f.claims.outcomes) != 1 {
					t.Fatalf("wrong dispatch or extra attempt: %d %s events=%v", r.Code, r.Body, f.claims.events)
				}
				if request.SamplingFields().Valid&contract.SamplingPenalties != contract.SamplingPenalties {
					t.Fatal("mutated caller")
				}
			})
		}
	}
}

func TestOptionalSamplingRefusesInvalidOrUnrepresentableInputBeforeClaims(t *testing.T) {
	for _, tc := range []struct {
		name, fields string
		kind         contract.Type
		target       string
	}{
		{"off", samplingPenalties, contract.TypeAnthropicCompatible, "claude-sonnet-4-5"},
		{"type", `"presence_penalty":"0"`, contract.TypeAnthropicCompatible, "claude-sonnet-4-5"},
		{"invalid-second", `"presence_penalty":0,"frequency_penalty":2.00000000000000000001`, contract.TypeAnthropicCompatible, "claude-sonnet-4-5"},
		{"unknown", samplingPenalties + `,"future_field":true`, contract.TypeAnthropicCompatible, "claude-sonnet-4-5"},
		{"bad-effort", samplingPenalties + `,"reasoning_effort":"fast"`, contract.TypeAISDKGatewayV3, "anthropic/claude-opus-5.5"},
		{"conflict", samplingPenalties + `,"temperature":1,"top_p":1`, contract.TypeAISDKGatewayV3, "anthropic/claude-opus-5.5"},
		{"cache", samplingPenalties + `,"cache_control":{"type":"ephemeral"}`, contract.TypeAISDKGatewayV3, "google/gemini-example"},
		{"fixed-boundary", `"presence_penalty":0,"frequency_penalty":2`, contract.TypeGoogleGemini, "gemini-4-carbon"},
		{"fixed-k", samplingPenalties + `,"top_k":0`, contract.TypeGoogleGemini, "gemini-4-carbon"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newServiceFixture(t, nil)
			f.personal.preflight.AutoIgnoreUnsupportedParameters = tc.name != "off"
			f.personal.snapshot.PersonalPreflight = f.personal.preflight
			c := &f.personal.snapshot.Candidates[0]
			c.ConnectorType, c.UpstreamModelID = tc.kind, tc.target
			raw := `{"model":"provider/model",` + samplingChat + `,` + tc.fields + `}`
			r := httptest.NewRecorder()
			f.service.Chat(context.Background(), r, 1, decodeChatForTest(t, raw), []byte(raw), "application/json", "en")
			if r.Code != 400 || len(f.claims.events) != 0 {
				t.Fatalf("expected local refusal, got %d %s events=%v", r.Code, r.Body, f.claims.events)
			}
		})
	}
}

func TestOptionalSamplingDoesNotRemoveAppliedConfiguration(t *testing.T) {
	for _, mode := range []string{"forced-identical", "site-only", "unused-default", "manual"} {
		t.Run(mode, func(t *testing.T) {
			c := samplingCandidate(RouteCandidate{})
			raw := `{"model":"provider/model",` + samplingChat + `,"frequency_penalty":0`
			if mode != "site-only" {
				raw += `,"presence_penalty":0`
			}
			r := chatRequest(decodeChatForTest(t, raw+"}"))
			d := requestadaptation.Empty(requestadaptation.ScopeEndpoint)
			switch mode {
			case "forced-identical":
				d.BodyForced.Values["/presence_penalty"] = json.RawMessage("0")
			case "manual":
				if err := r.excludeFields([]string{"presence_penalty"}); err != nil {
					t.Fatal(err)
				}
			default:
				d.BodyDefaults.Values["/presence_penalty"] = json.RawMessage("0")
			}
			p, err := prepareAdaptedAttempt(r, c.ConnectorType, d, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer p.clear()
			c.prepared = p
			registry := connector.NewDefaultRegistry()
			original := p.source(r).samplingFields()
			rejected := c.checkRequest(registry, p.source(r))
			chosen, cause := (samplingAlternative{c, rejected}).check(registry, r, r.samplingFields())
			ok := cause == nil
			if ok != (mode == "unused-default" || mode == "manual") {
				t.Fatalf("incorrect origin decision: %v (%v)", ok, rejected)
			}
			if ok {
				want := contract.SamplingPenalties
				if mode == "manual" {
					want = contract.SamplingFrequencyPenalty
				}
				if chosen.ignoredSampling != want {
					t.Errorf("wrong omissions %v", chosen.ignoredSampling.Names())
				}
				view := chosen.borrowRequest(r)
				if view.samplingFields().Present != 0 {
					t.Fatal("left penalties")
				}
				view.Clear()
			}
			if p.source(r).samplingFields() != original || c.ignoredSampling != 0 {
				t.Fatal("shared preparation changed")
			}
		})
	}
}

func TestOptionalSamplingSnapshotSurvivesRetry(t *testing.T) {
	f := newServiceFixture(t, nil)
	f.personal.preflight.AutoIgnoreUnsupportedParameters = true
	f.personal.preflight.SilentRetry = true
	f.personal.snapshot.PersonalPreflight = f.personal.preflight
	first := samplingCandidate(f.personal.snapshot.Candidates[0])
	second := first
	second.EndpointKeyID++
	second.EndpointID++
	second.ConnectorType = contract.TypeGoogleGemini
	second.UpstreamModelID = "gemini-4-carbon"
	f.personal.snapshot.Candidates = []RouteCandidate{first, second}
	f.addDispatch(first)
	f.addDispatch(second)
	f.anthropic.attempt = func(_ context.Context, in connector.AttemptInput) contract.AttemptResult {
		if in.Ingress.SamplingFields().Present != 0 {
			t.Error("first attempt carried unsupported fields")
		}
		f.personal.preflight.AutoIgnoreUnsupportedParameters = false
		return contract.AttemptResult{Failure: contract.FailureUpstream, UpstreamStatus: 503}
	}
	f.service.connectors[second.ConnectorType].(*fakeConnector).attempt = func(_ context.Context, in connector.AttemptInput) contract.AttemptResult {
		if in.Ingress.SamplingFields().Present != contract.SamplingSeed {
			t.Error("second attempt lost supported seed")
		}
		return contract.AttemptResult{Success: true, Committed: true, UpstreamStatus: 200, ClientStatus: 200, Usage: contract.Usage{Present: true}}
	}
	raw := `{"model":"provider/model",` + samplingChat + `,` + samplingPenalties + `,"seed":-1}`
	r := httptest.NewRecorder()
	f.service.Chat(context.Background(), r, 1, decodeChatForTest(t, raw), []byte(raw), "application/json", "en")
	if r.Code != 200 || len(f.claims.claims) != 2 || len(f.claims.outcomes) != 2 || len(f.claims.requestResults) != 1 || f.personal.preCalls != 1 {
		t.Fatalf("bad retry %d %s events=%v", r.Code, r.Body, f.claims.events)
	}
}

func TestOptionalSamplingResponsesConversionRechecksEachStage(t *testing.T) {
	c := RouteCandidate{ConnectorType: contract.TypeAISDKGatewayV3, UpstreamModelID: "openai/gpt-5.4"}
	registry := connector.NewDefaultRegistry()
	for _, extra := range []string{"", `,"future":true`, `,"temperature":0.5,"reasoning":{"effort":"high"}`} {
		raw := `{"model":"provider/model","input":"hello","presence_penalty":0` + extra + `}`
		req, err := openai.DecodeInferenceRequest(strings.NewReader(raw), contract.OperationResponses, openai.MaxRequestBodyBytes)
		if err != nil {
			t.Fatal(err)
		}
		r := inferenceRequest(req)
		rejected := c.checkRequest(registry, r)
		chosen, cause := (samplingAlternative{c, rejected}).check(registry, r, r.samplingFields())
		ok := cause == nil
		want := contract.SamplingPresencePenalty
		if strings.Contains(extra, "temperature") {
			want |= contract.SamplingTemperature
		}
		if ok == strings.Contains(extra, "future") || ok && chosen.ignoredSampling != want {
			t.Errorf("unexpected conversion: %s %v %v %v", extra, rejected, ok, chosen.ignoredSampling.Names())
		}
		unverified := c
		unverified.UpstreamModelID = "anthropic/claude-opus-5.5"
		reason := unverified.checkRequest(registry, r)
		if _, failure := (samplingAlternative{unverified, reason}).check(registry, r, r.samplingFields()); failure == nil {
			t.Error("weakened storage control")
		}
		r.Clear()
	}
}
