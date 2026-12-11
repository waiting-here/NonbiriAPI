package gemini

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

type discoveryBackend struct {
	do func(*http.Request) (*http.Response, error)
}

func (b discoveryBackend) Open(string) (backend.EndpointClient, error) { return b, nil }
func (discoveryBackend) MaxResponseBytes() int64                       { return 1 << 20 }
func (discoveryBackend) BaseURL() string                               { return "https://provider.example/v1beta/models" }
func (b discoveryBackend) Do(r *http.Request) (*http.Response, error)  { return b.do(r) }
func TestGeminiDiscoveryPaginationMethodFilterAndSecretGuard(t *testing.T) {
	for _, mode := range []string{"valid", "proto names", "error envelope", "conflicting token", "conflicting methods", "cycle", "secret", "oversized", "unsupported"} {
		t.Run(mode, func(t *testing.T) {
			calls := 0
			outbound := discoveryBackend{do: func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Header.Get("X-Goog-Api-Key") != "secret-value" || r.Header.Get("Authorization") != "" || r.URL.Query().Get("key") != "" {
					t.Fatal("invalid authentication")
				}
				body := `{"models":[{"name":"models/chat-a","supportedGenerationMethods":["generateContent"]},{"name":"models/embed-a","supportedGenerationMethods":["embedContent"]}],"nextPageToken":"a/b?c"}`
				if calls == 2 {
					if r.URL.Query().Get("pageToken") != "a/b?c" {
						t.Fatal(r.URL)
					}
					body = `{"models":[{"name":"models/chat-b","supportedGenerationMethods":["generateContent"]},{"name":"models/chat-a","supportedGenerationMethods":["generateContent"]}]}`
				}
				switch mode {
				case "proto names":
					if calls == 1 {
						body = strings.NewReplacer("supportedGenerationMethods", "supported_generation_methods", "nextPageToken", "next_page_token").Replace(body)
					} else {
						body = `{"models":[{"name":"models/chat-b","supportedGenerationMethods":["generateContent","countTokens"],"supported_generation_methods":[ "countTokens", "generateContent" ]}]}`
					}
				case "error envelope":
					body = `{"models":[],"error":{"message":"unavailable"}}`
				case "conflicting token":
					body = `{"models":[],"nextPageToken":"","next_page_token":"another"}`
				case "conflicting methods":
					if calls == 2 {
						body = `{"models":[{"name":"models/chat-b","supportedGenerationMethods":[],"supported_generation_methods":["generateContent"]}]}`
					}
				case "cycle":
					body = `{"models":[],"nextPageToken":"a/b?c"}`
				case "secret":
					body = `{"models":[{"name":"models/secret-value","supportedGenerationMethods":["generateContent"]}]}`
				case "oversized":
					body = `{"models":[],"metadata":"` + strings.Repeat("a", 1<<20) + `"}`
				case "unsupported":
					body = `{"models":[{"name":"models/embedding","supportedGenerationMethods":["embedContent"]}]}`
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
			}}
			result := (ModelDiscoverer{}).Discover(context.Background(), contract.DiscoveryInput{Backend: outbound, Target: contract.NewTarget(contract.TypeGoogleGemini, "https://provider.example/v1beta/models", ""), Credential: contract.NewShortLivedSecret([]byte("secret-value"), nil)})
			if mode == "valid" || mode == "proto names" {
				if result.Failure != contract.DiscoveryFailureNone || len(result.Models) != 2 || fmt.Sprint(result.Models[0]) == "" || calls != 2 {
					t.Fatal(result, calls)
				}
			} else if mode == "unsupported" {
				if result.Failure != contract.DiscoveryFailureNone || len(result.Models) != 0 {
					t.Fatal(result)
				}
			} else if result.Failure != contract.DiscoveryFailureProtocol || len(result.Models) != 0 {
				t.Fatal(result)
			}
		})
	}
}

func TestGeminiDiscoveryOptionalMethodsAndAtomicPages(t *testing.T) {
	var entries []string
	for i := range 66 {
		method := "embedContent"
		if i < 49 {
			method = "generateContent"
		}
		entries = append(entries, fmt.Sprintf(`{"name":"models/m-%d","supportedGenerationMethods":["%s"]}`, i, method))
	}
	for _, tc := range []struct {
		name, field string
		invalid     bool
	}{
		{"omitted", "", false},
		{"empty", `,"supportedGenerationMethods":[]`, false},
		{"null", `,"supportedGenerationMethods":null`, false},
		{"wrong type", `,"supportedGenerationMethods":"generateContent"`, true},
		{"wrong element after match", `,"supportedGenerationMethods":["generateContent",1]`, true},
		{"null element after match", `,"supportedGenerationMethods":["generateContent",null]`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			b := discoveryBackend{do: func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Header.Get("X-Goog-Api-Key") != "fixture-secret" || r.URL.Query().Has("key") {
					t.Fatal("wrong discovery authentication")
				}
				body := `{"models":[` + strings.Join(entries, ",") + `],"nextPageToken":"next"}`
				if calls == 2 && r.URL.Query().Get("pageToken") == "next" {
					body = `{"models":[{"name":"models/other"` + tc.field + `}]}`
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
			}}
			result := (ModelDiscoverer{}).Discover(context.Background(), contract.DiscoveryInput{Backend: b, Target: contract.NewTarget(contract.TypeGoogleGemini, b.BaseURL(), ""), Credential: contract.NewShortLivedSecret([]byte("fixture-secret"), nil)})
			if calls != 2 || result.UpstreamStatus != 200 || !result.ResponseReceived {
				t.Fatalf("calls=%d status=%d", calls, result.UpstreamStatus)
			}
			if tc.invalid {
				if result.Failure != contract.DiscoveryFailureProtocol || len(result.Models) != 0 {
					t.Fatalf("malformed page returned %q and %d models", result.Failure, len(result.Models))
				}
				return
			}
			if !result.Succeeded() || len(result.Models) != 49 {
				t.Fatalf("failure=%q models=%d", result.Failure, len(result.Models))
			}
			for i, model := range result.Models {
				if model.ID != fmt.Sprintf("m-%d", i) || model.Provider != "google" || !model.NativeServices.Has(contract.NativeServiceGeminiGenerateContent) {
					t.Fatalf("unexpected model at %d: %v", i, model)
				}
			}
		})
	}
}
