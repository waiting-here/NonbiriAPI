package app

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

func TestGatewayHTTPUnicodeDeltasAcrossPackets(t *testing.T) {
	resume := make(chan bool)
	f := newModelHTTPFixture(t, nil, "ai-sdk-gateway-v4", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/language-model" {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flush := w.(http.Flusher)
		send := func(frame string) { io.WriteString(w, "data: "+frame+"\n\n"); flush.Flush() }
		send(`{"type":"stream-start","warnings":{"unexpected":"private warning details"}}`)
		send(`{"type":"reasoning-start","id":"r"}`)
		// Interrupt one JSON escape at an HTTP flush, then complete its pair in a
		// separate SSE event after the caller has already observed the plain text.
		io.WriteString(w, `data: {"type":"reasoning-delta","id":"r","delta":"live\ud8`)
		flush.Flush()
		io.WriteString(w, "3d\"}\n\n")
		flush.Flush()
		select {
		case complete := <-resume:
			if !complete {
				send(`{"type":"reasoning-end","id":"r"}`)
				return
			}
		case <-r.Context().Done():
			return
		}
		send(`{"type":"reasoning-delta","id":"r","delta":"\ude03"}`)
		send(`{"type":"reasoning-end","id":"r"}`)
		send(`{"type":"text-start","id":"t"}`)
		send(`{"type":"text-delta","id":"t","delta":"\ud83c"}`)
		send(`{"type":"text-delta","id":"t","delta":"\udf31"}`)
		send(`{"type":"text-end","id":"t"}`)
		send(`{"type":"finish","finishReason":{"unified":"stop"},"usage":{"inputTokens":{"total":3,"noCache":3,"cacheRead":0,"cacheWrite":0},"outputTokens":{"total":2,"text":1,"reasoning":1}}}`)
	})
	setGatewayFixtureUpstreamModel(t, f, "openai/private-model")
	f.exec(t, "UPDATE endpoint_keys SET force_store_false=0")
	f.exec(t, "UPDATE models SET model_types=17,flatten_tool_calls=0,cloudflare_proxy_enabled=0")
	for _, tc := range []struct{ path, body, reason, text, done, usage string }{
		{"/v1/chat/completions", `{"model":"provider/self","messages":[{"role":"user","content":"hello"}],"stream":true,"stream_options":{"include_usage":true}}`, `"reasoning_content":"😃"`, `"content":"🌱"`, "[DONE]", `"completion_tokens":2`},
		{"/v1/responses", `{"model":"provider/self","input":"hello","stream":true,"store":false}`, "event: response.reasoning_text.delta", "event: response.output_text.delta", "event: response.completed", `"output_tokens":2`},
	} {
		for _, mode := range []string{"complete", "incomplete"} {
			t.Run(tc.path+"/"+mode, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
				defer cancel()
				req, err := http.NewRequestWithContext(ctx, "POST", f.server.URL+tc.path, strings.NewReader(tc.body))
				if err != nil {
					t.Fatal(err)
				}
				req.Host = auditUserHost
				req.Header.Set("Authorization", "Bearer "+f.caller)
				req.Header.Set("Content-Type", "application/json")
				resp, err := f.server.Client().Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				scan := bufio.NewScanner(resp.Body)
				var out strings.Builder
				live := false
				for scan.Scan() {
					line := scan.Text()
					out.WriteString(line)
					out.WriteByte('\n')
					if !live && strings.Contains(line, `"live"`) {
						live = true
						select {
						case resume <- (mode == "complete"):
						case <-ctx.Done():
							t.Fatal(ctx.Err())
						}
					}
				}
				if err := scan.Err(); err != nil {
					t.Fatal(err)
				}
				wire := out.String()
				if resp.StatusCode != 200 || !live || strings.ContainsRune(wire, '\uFFFD') || strings.Contains(wire, "private warning details") {
					t.Fatalf("HTTP %d: %s", resp.StatusCode, wire)
				}
				if mode == "incomplete" {
					if strings.Contains(wire, tc.done) || !(strings.Contains(wire, "error") || strings.Contains(wire, "response.failed")) {
						t.Fatalf("missing stream error: %s", wire)
					}
					return
				}
				for _, want := range []string{tc.reason, tc.text, tc.done, tc.usage, "🌱", "😃"} {
					if !strings.Contains(wire, want) {
						t.Fatalf("missing %s in %s", want, wire)
					}
				}
			})
		}
	}
}

// The terminal Responses projection repeats the completed text. Its output can
// reach the platform limit after valid deltas have already reached the client.
func TestForegroundLanguageAfterStreamCommit(t *testing.T) {
	f := newModelHTTPFixtureWithEgress(t, nil, "ai-sdk-gateway-v4", func(options *egress.StackOptions, base string) string {
		options.MaxResponseBytes = httperr.MaxSSEErrorFrameBytes + 9000
		return base
	}, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for _, frame := range []string{
			`{"type":"stream-start"}`, `{"type":"text-start","id":"t"}`,
			`{"type":"text-delta","id":"t","delta":"` + strings.Repeat("x", 3700) + `"}`,
			`{"type":"text-end","id":"t"}`,
			`{"type":"finish","finishReason":{"unified":"stop"},"usage":{"inputTokens":{"total":3,"noCache":3,"cacheRead":0,"cacheWrite":0},"outputTokens":{"total":2,"text":2,"reasoning":0}}}`,
		} {
			_, _ = io.WriteString(w, "data: "+frame+"\n\n")
			w.(http.Flusher).Flush()
		}
	})
	setGatewayFixtureUpstreamModel(t, f, "openai/private-model")
	f.exec(t, `UPDATE endpoint_keys SET force_store_false=0`)
	f.exec(t, `UPDATE models SET model_types=17,flatten_tool_calls=0,cloudflare_proxy_enabled=0`)
	f.exec(t, `INSERT INTO user_foreground_languages VALUES(?,'en',1)`, f.userID)
	for _, test := range []struct{ header, message string }{
		{"", "[NonbiriAPI] response conversion failed"}, {"zh-CN", "[NonbiriAPI] 响应格式转换失败"},
	} {
		status, headers, data := modelLanguageRequest(t, f, "/v1/responses", `{"model":"provider/self","input":"hello","stream":true,"store":false}`, test.header)
		wire := string(data)
		if status != 200 || !strings.HasPrefix(headers.Get("Content-Type"), "text/event-stream") || headers.Get("Content-Language") != "" ||
			!strings.Contains(wire, "event: response.output_text.delta") || strings.Contains(wire, "event: response.completed") ||
			!strings.Contains(wire, `"code":"internal"`) || !strings.Contains(wire, `"source":"platform"`) || !strings.Contains(wire, test.message) {
			t.Fatalf("HTTP %d %v, terminal bytes %s", status, headers, wire[max(0, len(wire)-600):])
		}
	}
}
