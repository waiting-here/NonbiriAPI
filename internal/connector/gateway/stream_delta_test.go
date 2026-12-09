package gateway

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestStreamDeltaUnicodeBoundaries(t *testing.T) {
	const start = `{"type":"text-start","id":"t"}`
	const closeText = `{"type":"text-end","id":"t"}`
	const first = `{"type":"text-delta","id":"t","delta":"\uD83D"}`
	const second = `{"type":"text-delta","id":"t","delta":"\uDE00"}`
	const reason = `{"type":"reasoning-start","id":"t"}`
	const reasonLow = `{"type":"reasoning-delta","id":"t","delta":"\ude00"}`
	cases := []struct {
		name     string
		events   []string
		want     []string
		material string
	}{
		{"paired", []string{start, first, second, closeText}, []string{`"content":"😀"`}, ""},
		{"complete", []string{start, `{"type":"text-delta","id":"t","delta":"\ud83d\ude00"}`, closeText}, []string{`"content":"😀"`}, ""},
		{"repeated", []string{start, `{"type":"text-delta","id":"t","delta":"head\ud83d"}`, `{"type":"text-delta","id":"t","delta":"\ude00mid\ud83d"}`, `{"type":"text-delta","id":"t","delta":"\ude03tail"}`, closeText}, []string{`"content":"head"`, `"content":"😀mid"`, `"content":"😃tail"`}, ""},
		{"literal", []string{start, first, `{"type":"text-delta","id":"t","delta":"\ude00\\ud83d"}`, closeText}, []string{`"content":"😀\\ud83d"`}, ""},
		{"standalone-low", []string{start, second, closeText}, nil, ""},
		{"unfinished", []string{start, first, closeText}, nil, ""},
		{"incomplete-at-finish", []string{start, first}, nil, ""},
		{"unrelated-type", []string{start, reason, first, reasonLow}, nil, ""},
		{"unrelated-block", []string{start, `{"type":"text-start","id":"u"}`, first, strings.Replace(second, `"t"`, `"u"`, 1)}, nil, ""},
		{"separated-in-block", []string{start, first, `{"type":"text-delta","id":"t","delta":"middle"}`, second}, nil, ""},
		{"duplicate-key", []string{start, `{"type":"text-delta","id":"t","delta":"\ud83d","\u0064elta":"x"}`}, nil, ""},
		{"bad-metadata", []string{start, `{"type":"text-delta","id":"t","delta":"\ud83d","extension":"\ude00"}`}, nil, ""},
		{"tool-delta", []string{`{"type":"tool-input-start","id":"t","toolName":"clock"}`, `{"type":"tool-input-delta","id":"t","delta":"\ud83d"}`}, nil, ""},
		{"original-private-material", []string{start, `{"type":"text-delta","id":"t","delta":"synthetic-private\ud83d"}`, second, closeText}, nil, "synthetic-private"},
		{"assembled-private-material", []string{start, `{"type":"text-delta","id":"t","delta":"fixture\ud83d"}`, `{"type":"text-delta","id":"t","delta":"\ude00secret"}`, closeText}, nil, "fixture😀secret"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := sse(append(tc.events, textParts[4])...)
			a, _ := NewAdapter(&fakeBackend{do: func(*http.Request) (*http.Response, error) { return response(body, "text/event-stream"), nil }})
			credential := secret()
			if tc.material != "" {
				credential.Clear()
				credential = contract.NewShortLivedSecret([]byte(tc.material), []byte("fixture-cipher-long"))
			}
			w := httptest.NewRecorder()
			result := a.Attempt(context.Background(), w, target(), credential, chat(t, strings.TrimSuffix(prompt, "}")+`,"stream":true}`), nil, "")
			wire := w.Body.String()
			if result.Success != (tc.want != nil) || strings.Contains(wire, "[DONE]") != (tc.want != nil) || strings.ContainsRune(wire, '\uFFFD') || tc.material != "" && strings.Contains(wire, tc.material) {
				t.Fatalf("success=%v committed=%v body=%s", result.Success, result.Committed, wire)
			}
			for _, want := range tc.want {
				if !strings.Contains(wire, want) {
					t.Fatalf("missing %s in %s", want, wire)
				}
			}
		})
	}
}
