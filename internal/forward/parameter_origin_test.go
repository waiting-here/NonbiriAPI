package forward

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

func TestRequestAdviceFollowsTheAppliedCacheSource(t *testing.T) {
	const marker = `{"type":"ephemeral","ttl":"5m"}`
	for _, scope := range []requestadaptation.Scope{requestadaptation.ScopeEndpoint, requestadaptation.ScopePersonalModel, requestadaptation.ScopeCharityModel, requestadaptation.ScopeBinding} {
		for _, mode := range []string{"default", "caller", "forced"} {
			t.Run(string(scope)+"/"+mode, func(t *testing.T) {
				f := newServiceFixture(t, nil)
				c, model := &f.personal.snapshot.Candidates[0], "provider/model"
				want := "your model and its endpoint"
				if scope == requestadaptation.ScopeCharityModel || scope == requestadaptation.ScopeBinding {
					c, model = &f.charity.snapshot.Candidates[0], "[公益]care/model"
					want = "model and its bindings"
				}
				c.BindingID = 31
				c.ConnectorType, c.UpstreamModelID = contract.TypeAISDKGatewayV3, "google/private-model"
				f.service.adaptations = adaptationReaderFunc(func(refs []requestadaptation.Ref) map[requestadaptation.Ref]requestadaptation.Snapshot {
					out := map[requestadaptation.Ref]requestadaptation.Snapshot{}
					for _, ref := range refs {
						d := requestadaptation.Empty(ref.Scope)
						if ref.Scope == scope {
							section := &d.BodyDefaults
							if mode == "forced" {
								section = &d.BodyForced
							}
							section.Mode = requestadaptation.ModeReplace
							section.Values["/cache_control"] = json.RawMessage(marker)
						}
						out[ref] = requestadaptation.Snapshot{Document: d, Revision: "1"}
					}
					return out
				})
				raw := `{"model":"` + model + `",` + samplingChat
				if mode != "default" {
					raw += `,"cache_control":` + marker
				}
				raw += "}"
				if mode == "caller" {
					want = "Your client sent a cache marker"
				}
				r := httptest.NewRecorder()
				f.service.Chat(context.Background(), r, 1, decodeChatForTest(t, raw), []byte(raw), "application/json", "en")
				message := r.Body.String()
				if r.Code != 400 || !strings.Contains(message, "cache_control") || !strings.Contains(message, want) || strings.Contains(message, "private-model") || strings.Contains(message, "ephemeral") || len(f.claims.events) > 0 {
					t.Fatalf("status=%d, message=%s, events=%v", r.Code, message, f.claims.events)
				}
			})
		}
	}
}

func TestParameterAdviceIsScopedReconstructedAndLocalized(t *testing.T) {
	for _, tc := range []struct{ field, reason, source, zh string }{
		{"presence_penalty", "unsupported top-level field", "client", "填 0"},
		{"frequency_penalty", "configured provider would omit this field", "client", "填 0"},
		{"reasoning_effort", "unsupported effort value", "client", "可识别"},
		{"reasoning_effort", "effort is not enabled for this model", "client", "所需档位"},
		{"reasoning_effort", "field cannot be represented by this connector", "client", "协议无法保留"},
		{"cache_control", "cache mapping is not enabled for this model", "personal_setting", "自用模型"},
		{"cache_control", "unsupported top-level field", "charity_setting", "公益模型"},
		{"messages[].content[].cache_control", "cache lifetime must be 5m or 1h", "client", "5m"},
		{"top_p", "configured provider omits top_p when temperature is present", "client", "只发送"},
	} {
		detail := &requestattempt.RejectionDetail{ParameterSource: tc.source, Field: tc.field, Reason: tc.reason, Suggestion: "PRIVATE_SECRET"}
		encoded := requestattempt.EncodeDetail(detail)
		d := requestattempt.DecodeDetail(encoded)
		if d == nil || d.ParameterSource != tc.source || strings.Contains(encoded, "PRIVATE_SECRET") {
			t.Fatalf("lost origin: %s", encoded)
		}
		f := platformFailure(httperr.CodeInvalidRequest, "invalid request")
		f.detail = detail
		if v := f.publicError("zh").Message; !strings.Contains(v, tc.zh) || !strings.Contains(v, tc.field) || strings.Contains(v, "PRIVATE_SECRET") {
			t.Errorf("%s: %s", tc.field, v)
		}
	}
	bad := requestattempt.DecodeDetail(`{"field":"model","reason":"unsupported top-level field","parameter_source":"charity_setting","suggestion":"PRIVATE"}`)
	if bad == nil || bad.ParameterSource != "" || strings.Contains(bad.Suggestion, "PRIVATE") {
		t.Fatal("unverified source")
	}
	upstream := failureForAttempt(contract.AttemptResult{Failure: contract.FailureUpstream, UpstreamStatus: 400, Diagnostic: "private/cache_control"}, true)
	if v := upstream.publicError("zh"); v.Code != httperr.CodeUpstream || !strings.Contains(v.Message, "上游服务商") || strings.Contains(v.Message, "cache_control") || v.Diag != "" {
		t.Fatal("provider response reclassified")
	}
}
