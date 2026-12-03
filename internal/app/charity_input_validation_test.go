package app

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func TestHTTPCharityInputValidationSettlementAndLog(t *testing.T) {
	const chat = `{"error":{"type":"invalid_request_error","code":"invalid_request","param":"messages.1.tool_calls.0.extra_content","message":"The request contains an unsupported or invalid field"}}`
	const anthropic = `{"type":"error","error":{"type":"invalid_request_error","message":"This model does not support assistant message prefill. The conversation must end with a user message."}}`
	const validation = `{"detail":[{"loc":["body","messages",0,"name"],"type":"extra_forbidden","input":"PRIVATE_INPUT","msg":"PRIVATE_INPUT"}]}`
	cases := []struct {
		scenario, media, body, code string
		status                      int
		recognized                  bool
	}{
		{"field", "text/event-stream", chat, "invalid_request", 400, true},
		{"prefill", "application/json", anthropic, "invalid_request_error", 400, true},
		{"validation", "application/json", validation, "", 422, true},
		{"header", "application/json", strings.ReplaceAll(validation, `"body"`, `"header"`), "", 422, false},
		{"accepted stream", "text/event-stream", "event: error\ndata: " + chat + "\n\n", "invalid_request", 200, false},
	}
	f := newModelHTTPFixture(t, nil, "openai-compatible", func(w http.ResponseWriter, r *http.Request) {
		var sent struct {
			Scenario string
			Messages []struct {
				Name      string
				ToolCalls []struct {
					ExtraContent json.RawMessage `json:"extra_content"`
				} `json:"tool_calls"`
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&sent); err != nil {
			t.Error(err)
			return
		}
		if len(sent.Messages) != 3 || sent.Messages[0].Name != "reader" || len(sent.Messages[1].ToolCalls) != 1 || !strings.Contains(string(sent.Messages[1].ToolCalls[0].ExtraContent), "original-signature") {
			t.Error("message name or tool call signature lost in transit")
		}
		for _, tc := range cases {
			if sent.Scenario == tc.scenario {
				w.Header().Set("Content-Type", tc.media)
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
				return
			}
		}
		t.Error("unexpected upstream scenario", sent.Scenario)
	})
	f.exec(t, "UPDATE charity_models SET flatten_tool_calls=0")
	f.exec(t, "UPDATE site_config SET value='1' WHERE key='charity_min_chars'")
	f.exec(t, `INSERT INTO donation_service_health(use_id,endpoint_key_id,native_service_bit,credential_version_id,streak_generation,failure_streak,failure_disabled,next_claim_seq,next_fold_seq,backoff_generation,backoff_episode,backoff_stage,updated_at)
SELECT a.use_id,dk.endpoint_key_id,a.native_service_bit,a.credential_version_id,nbi_u128(1),nbi_u128(2),0,nbi_u128(1),nbi_u128(1),1,0,0,unixepoch() FROM charity_use_availability a JOIN donation_keys dk ON dk.id=a.donation_key_id WHERE a.native_service_bit=1`)
	getAdmin := adminRouteDetail(t, f)
	for _, tc := range cases {
		t.Run(tc.scenario, func(t *testing.T) {
			stream := tc.media == "text/event-stream"
			body := `{"stream":` + strconv.FormatBool(stream) + `,"model":"[公益]provider/per_request","scenario":"` + tc.scenario + `","messages":[{"role":"user","name":"reader","content":"PRIVATE_INPUT"},{"role":"assistant","content":null,"tool_calls":[{"id":"call_test","type":"function","function":{"name":"reply","arguments":"{}"},"extra_content":{"google":{"thought_signature":"original-signature"}}}]},{"role":"tool","tool_call_id":"call_test","content":"done"}]}`
			status, raw, id := f.postWithID(t, "/v1/chat/completions", body)
			if (tc.status != 200 && status < 400) || strings.Contains(string(raw), "PRIVATE_INPUT") {
				t.Fatalf("client %d %s", status, raw)
			}
			admin := getAdmin(t, id)
			if len(admin.Attempts.Data) != 1 {
				t.Fatalf("attempts=%d", len(admin.Attempts.Data))
			}
			a := admin.Attempts.Data[0]
			if a.StatusCode == nil || *a.StatusCode != tc.status || (a.UpstreamCode == nil) != (tc.code == "") || a.UpstreamCode != nil && *a.UpstreamCode != tc.code {
				t.Fatalf("logged wrong upstream error: %+v", a)
			}
			effect, before, after, receipts := "incremented", "2", "3", 0
			wantCharge, wantCalls := 0, 0
			if tc.recognized {
				effect, after, receipts = "unchanged", "2", 1
			} else if tc.status == 200 {
				effect, before, after = "reset", "3", "0"
				wantCharge, wantCalls = 2400, 1
			}
			if a.HealthImpact == nil || a.HealthImpact.StreakEffect != effect || a.HealthImpact.StreakBefore != before || a.HealthImpact.StreakAfter != after {
				t.Fatal(a.HealthImpact)
			}
			if strings.Contains(string(f.ownLogJSON(t, id)), "PRIVATE_INPUT") {
				t.Fatal("private input reached the user's log")
			}
			var count, charged, reward, calls int
			err := f.store.DB().QueryRow(`SELECT count(ce.claim_id),cr.user_charge_milli,u.reward_actual_milli,u.calls_actual
FROM dispatch_claims c JOIN charity_reservations cr ON cr.logical_request_id=c.logical_request_id JOIN donation_usage_reservations u ON u.claim_id=c.id LEFT JOIN dispatch_caller_parameter_errors ce ON ce.claim_id=c.id WHERE c.logical_request_id=? GROUP BY c.id`, id).Scan(&count, &charged, &reward, &calls)
			if err != nil || count != receipts || charged != wantCharge || reward != 0 || calls != wantCalls {
				t.Fatal(count, charged, reward, calls, err)
			}
		})
	}
}
