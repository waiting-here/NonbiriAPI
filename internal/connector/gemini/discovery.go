package gemini

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/discoverydiag"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

type ModelDiscoverer struct{}

func (ModelDiscoverer) Discover(ctx context.Context, input contract.DiscoveryInput) (result contract.DiscoveryResult) {
	defer input.Credential.Clear()
	result = contract.DiscoveryResult{Failure: contract.DiscoveryFailureProtocol, Diagnostic: "model discovery failed"}
	defer func() {
		if ctx != nil {
			switch {
			case errors.Is(ctx.Err(), context.DeadlineExceeded):
				result.Failure = contract.DiscoveryFailureTimeout
			case errors.Is(ctx.Err(), context.Canceled):
				result.Failure = contract.DiscoveryFailureInterrupted
			}
		}
	}()
	if ctx == nil || backend.IsNil(input.Backend) || input.Target.Type() != contract.TypeGoogleGemini {
		return result
	}
	client, err := backend.OpenDiscovery(input.Backend, input.Target.BaseURL())
	if err != nil {
		result.Failure = contract.DiscoveryFailureTransport
		return result
	}
	key, ciphertext, ok := input.Credential.Take()
	if !ok {
		return result
	}
	defer clear(key)
	defer clear(ciphertext)
	guard := openai.NewResponseGuard(key, ciphertext)
	defer guard.Clear()
	var total int64
	count := 0
	pageToken := ""
	seenPages := map[string]bool{}
	seenModels := map[string]bool{}
	models := []contract.DiscoveredModel{}
	services, _ := contract.ParseNativeServices([]contract.NativeService{contract.NativeServiceGeminiGenerateContent})
	for page := 0; page < 20; page++ {
		endpoint := client.BaseURL() + "?pageSize=100"
		if pageToken != "" {
			endpoint += "&pageToken=" + url.QueryEscape(pageToken)
		}
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return result
		}
		request.Header.Set("X-Goog-Api-Key", string(key))
		request.Header.Set("Accept", "application/json")
		request = egress.WithResponseLimits(request, egress.ResponseLimits{JSONBytes: max(1, min(int64(openai.MaxModelsBodyBytes), input.Backend.MaxResponseBytes())-total)})
		response, err := client.Do(request)
		request.Header.Del("X-Goog-Api-Key")
		if response != nil {
			result.ResponseReceived = true
			result.UpstreamStatus = response.StatusCode
			if response.Request != nil {
				response.Request.Header.Del("X-Goog-Api-Key")
			}
		}
		if err != nil || response == nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			result.Failure = contract.DiscoveryFailureTransport
			return result
		}
		if response.StatusCode != 200 {
			switch response.StatusCode {
			case 401, 403:
				result.Failure = contract.DiscoveryFailureAuth
			case 429:
				result.Failure = contract.DiscoveryFailureRateLimit
			default:
				if response.StatusCode >= 500 && response.StatusCode <= 599 {
					result.Failure = contract.DiscoveryFailureUnavailable
				}
			}
			upstreamerror.InspectResponse(ctx, response, func(raw []byte) {
				media, params, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
				if response.StatusCode != 400 || err != nil || media != "application/json" ||
					len(response.Header.Values("Content-Type")) != 1 || response.Header.Get("Content-Encoding") != "" {
					return
				}
				for name, value := range params {
					if name != "charset" || !strings.EqualFold(value, "utf-8") {
						return
					}
				}
				if !guard.ContainsJSON(raw, raw) {
					result.Failure = discoveryEnvelopeFailure(raw)
				}
			})
			if response.Body != nil {
				_ = response.Body.Close()
			}
			return result
		}
		if response.Body == nil {
			return result
		}
		media, params, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
		if err != nil || media != "application/json" || response.Header.Get("Content-Encoding") != "" || len(response.Header.Values("Content-Type")) != 1 {
			_ = response.Body.Close()
			return result
		}
		for name, value := range params {
			if name != "charset" || !strings.EqualFold(value, "utf-8") {
				_ = response.Body.Close()
				return result
			}
		}
		limit := min(int64(openai.MaxModelsBodyBytes), input.Backend.MaxResponseBytes()) - total
		if limit <= 0 {
			_ = response.Body.Close()
			return result
		}
		raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
		_ = response.Body.Close()
		total += int64(len(raw))
		if err != nil || int64(len(raw)) > limit || guard.ContainsJSON(raw, raw) {
			clear(raw)
			return result
		}
		root, err := chatwire.Object(raw)
		if discoverydiag.ReportsError(root["error"]) {
			result.Diagnostic = discoverydiag.ErrReported.Error()
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), raw)
			clear(raw)
			return result
		}
		clear(raw)
		if err != nil {
			return result
		}
		var entries []json.RawMessage
		if json.Unmarshal(root["models"], &entries) != nil || chatwire.Null(root["models"]) {
			return result
		}
		count += len(entries)
		if count > openai.MaxDiscoveredModels {
			return result
		}
		for _, entry := range entries {
			model, err := chatwire.Object(entry)
			if err != nil {
				return result
			}
			name, ok := chatwire.String(model["name"])
			if !ok || !strings.HasPrefix(name, "models/") || !modelPattern.MatchString(strings.TrimPrefix(name, "models/")) {
				return result
			}
			methods, ok := generationMethods(model)
			if !ok {
				result.Diagnostic = "model generation methods must be consistent arrays of strings"
				return result
			}
			if !methods["generateContent"] || seenModels[name] {
				continue
			}
			seenModels[name] = true
			models = append(models, contract.DiscoveredModel{ID: strings.TrimPrefix(name, "models/"), Provider: "google", NativeServices: services})
		}
		pageToken = ""
		if !protoField(root, "nextPageToken", "next_page_token") {
			result.Diagnostic = "conflicting model page tokens"
			return result
		}
		if raw := root["nextPageToken"]; !chatwire.Null(raw) {
			var ok bool
			pageToken, ok = chatwire.String(raw)
			if !ok || len(pageToken) > 4096 {
				return result
			}
		}
		if pageToken == "" {
			result.Models = models
			result.Failure = contract.DiscoveryFailureNone
			result.Diagnostic = ""
			return result
		}
		if seenPages[pageToken] {
			return result
		}
		seenPages[pageToken] = true
	}
	return result
}

// Method order has no significance. A missing, null or empty list declares
// no supported methods. Null entries inside a list are invalid.
func generationMethods(model map[string]json.RawMessage) (map[string]bool, bool) {
	var result map[string]bool
	for _, key := range []string{"supportedGenerationMethods", "supported_generation_methods"} {
		raw, present := model[key]
		if !present {
			continue
		}
		var methods []json.RawMessage
		if json.Unmarshal(raw, &methods) != nil {
			return nil, false
		}
		names := make(map[string]bool)
		for _, item := range methods {
			name, ok := chatwire.String(item)
			if !ok {
				return nil, false
			}
			names[name] = true
		}
		if result != nil && !maps.Equal(result, names) {
			return nil, false
		}
		result = names
	}
	return result, true
}
