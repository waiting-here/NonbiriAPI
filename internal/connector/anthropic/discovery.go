package anthropic

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/discoverydiag"
	"github.com/waiting-here/NonbiriAPI/internal/diagnostic"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

const (
	MaxDiscoveryPages      = 20
	MaxDiscoveredModels    = 1000
	MaxModelsResponseBytes = 1 << 20
	MaxCursorBytes         = 512
	maxDiscoveryDiagnostic = 512
)

type ModelDiscoverer struct{}

func (ModelDiscoverer) Discover(ctx context.Context, input connectorcontract.DiscoveryInput) connectorcontract.DiscoveryResult {
	if ctx == nil {
		if input.Credential != nil {
			input.Credential.Clear()
		}
		return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "model discovery is unavailable")
	}
	if kind, failed := discoveryContextFailure(ctx, nil); failed {
		if input.Credential != nil {
			input.Credential.Clear()
		}
		return failedDiscoveryResult(kind, nil, discoveryContextDiagnostic(kind))
	}
	if backend.IsNil(input.Backend) || input.Target.Type() != connectorcontract.TypeAnthropicCompatible || input.Credential == nil {
		if input.Credential != nil {
			input.Credential.Clear()
		}
		return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "model discovery is unavailable")
	}
	client, err := backend.OpenDiscovery(input.Backend, input.Target.BaseURL())
	if err != nil || nilEndpointClient(client) {
		input.Credential.Clear()
		if kind, failed := discoveryContextFailure(ctx, err); failed {
			return failedDiscoveryResult(kind, nil, discoveryContextDiagnostic(kind))
		}
		if err != nil {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureTransport, nil, discoverydiag.RequestError(err))
		}
		return failedDiscoveryResult(connectorcontract.DiscoveryFailureTransport, nil, "egress client unavailable")
	}
	plaintext, ciphertext, ok := input.Credential.Take()
	if !ok {
		clear(plaintext)
		clear(ciphertext)
		return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "credential unavailable")
	}
	wireGuard := newSensitiveGuard(plaintext, ciphertext)
	semanticGuard := wireGuard.clone()
	defer wireGuard.Clear()
	defer semanticGuard.Clear()
	clear(ciphertext)
	defer clear(plaintext)

	models := make([]connectorcontract.DiscoveredModel, 0, 100)
	seenIDs := make(map[string]struct{})
	seenCursors := make(map[string]struct{})
	cursor := ""
	remaining := int64(MaxModelsResponseBytes)
	for page := 0; page < MaxDiscoveryPages; page++ {
		if kind, failed := discoveryContextFailure(ctx, nil); failed {
			return failedDiscoveryResult(kind, nil, discoveryContextDiagnostic(kind))
		}
		requestURL, err := modelsPageURL(client.BaseURL(), cursor)
		if err != nil {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "upstream request could not be built")
		}
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
		if err != nil {
			if kind, failed := discoveryContextFailure(ctx, err); failed {
				return failedDiscoveryResult(kind, nil, discoveryContextDiagnostic(kind))
			}
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "upstream request could not be built")
		}
		request.Header.Set("X-Api-Key", string(plaintext))
		request.Header.Set("Anthropic-Version", AnthropicVersion)
		request.Header.Set("Accept", "application/json")
		request = egress.WithResponseLimits(request, egress.ResponseLimits{JSONBytes: max(1, remaining)})
		response, err := client.Do(request)
		request.Header.Del("X-Api-Key")
		if response != nil && response.Request != nil {
			response.Request.Header.Del("X-Api-Key")
		}
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			if kind, failed := discoveryContextFailure(ctx, err); failed {
				return failedDiscoveryResult(kind, response, discoveryContextDiagnostic(kind))
			}
			if response != nil {
				kind := connectorcontract.DiscoveryFailureProtocol
				if response.StatusCode < http.StatusOK || response.StatusCode > 299 {
					kind = discoveryStatusFailure(response.StatusCode)
				}
				return failedDiscoveryResult(kind, response, discoverydiag.RequestError(err))
			}
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureTransport, nil, discoverydiag.RequestError(err))
		}
		if kind, failed := discoveryContextFailure(ctx, nil); failed {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			return failedDiscoveryResult(kind, response, discoveryContextDiagnostic(kind))
		}
		if response == nil {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureTransport, nil, "upstream response was unavailable")
		}
		if response.StatusCode < http.StatusOK || response.StatusCode > 299 {
			_ = (upstreamerror.Context{}).ReadResponse(ctx, response)
			if response.Body != nil {
				_ = response.Body.Close()
			}
			return failedDiscoveryResult(discoveryStatusFailure(response.StatusCode), response, fmt.Sprintf("upstream returned status %d", response.StatusCode))
		}
		if response.Body == nil {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream response was unavailable")
		}
		if !validResponseMediaType(response, "application/json") {
			_ = (upstreamerror.Context{}).ReadResponse(ctx, response)
			_ = response.Body.Close()
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream response content type was invalid")
		}
		body, readErr := io.ReadAll(io.LimitReader(response.Body, remaining+1))
		_ = response.Body.Close()
		if readErr != nil {
			clear(body)
			if kind, failed := discoveryContextFailure(ctx, readErr); failed {
				return failedDiscoveryResult(kind, response, discoveryContextDiagnostic(kind))
			}
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream response could not be read")
		}
		if int64(len(body)) > remaining {
			clear(body)
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream models response exceeded its limit")
		}
		if kind, failed := discoveryContextFailure(ctx, nil); failed {
			clear(body)
			return failedDiscoveryResult(kind, response, discoveryContextDiagnostic(kind))
		}
		if wireGuard.Contains(body) {
			clear(body)
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream models response was rejected")
		}
		remaining -= int64(len(body))
		entries, hasMore, lastID, parseErr := parseModelsPage(body)
		if parseErr != nil {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		}
		clear(body)
		if errors.Is(parseErr, discoverydiag.ErrReported) {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, discoverydiag.ErrReported.Error())
		}
		if parseErr != nil {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "invalid upstream models response")
		}
		for _, entry := range entries {
			if containsSensitiveDiscoveryText(semanticGuard, entry.ID) || containsSensitiveDiscoveryText(semanticGuard, entry.Provider) {
				return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "upstream models response was rejected")
			}
			if _, duplicate := seenIDs[entry.ID]; duplicate || len(models) == MaxDiscoveredModels {
				return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "invalid upstream models response")
			}
			seenIDs[entry.ID] = struct{}{}
			models = append(models, entry)
		}
		if !hasMore {
			return connectorcontract.DiscoveryResult{
				Models:           models,
				Failure:          connectorcontract.DiscoveryFailureNone,
				UpstreamStatus:   response.StatusCode,
				ResponseReceived: true,
			}
		}
		if len(models) >= MaxDiscoveredModels || len(entries) == 0 || page+1 == MaxDiscoveryPages {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "invalid upstream models response")
		}
		next := lastID
		if len([]byte(next)) > MaxCursorBytes || next == cursor {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "invalid upstream models response")
		}
		if _, duplicate := seenCursors[next]; duplicate {
			return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, response, "invalid upstream models response")
		}
		seenCursors[next] = struct{}{}
		cursor = next
	}
	return failedDiscoveryResult(connectorcontract.DiscoveryFailureProtocol, nil, "invalid upstream models response")
}

func failedDiscoveryResult(kind connectorcontract.DiscoveryFailureKind, response *http.Response, message string) connectorcontract.DiscoveryResult {
	status := 0
	received := response != nil
	if received {
		status = response.StatusCode
	}
	return connectorcontract.DiscoveryResult{
		Failure:          kind,
		UpstreamStatus:   status,
		ResponseReceived: received,
		Diagnostic:       diagnostic.BoundTo(message, maxDiscoveryDiagnostic),
	}
}

func discoveryStatusFailure(status int) connectorcontract.DiscoveryFailureKind {
	if status >= 500 && status <= 599 {
		return connectorcontract.DiscoveryFailureUnavailable
	}
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return connectorcontract.DiscoveryFailureAuth
	case http.StatusTooManyRequests:
		return connectorcontract.DiscoveryFailureRateLimit
	default:
		return connectorcontract.DiscoveryFailureProtocol
	}
}

func discoveryContextFailure(ctx context.Context, err error) (connectorcontract.DiscoveryFailureKind, bool) {
	if ctx != nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return connectorcontract.DiscoveryFailureTimeout, true
	case errors.Is(err, context.Canceled):
		return connectorcontract.DiscoveryFailureInterrupted, true
	default:
		return connectorcontract.DiscoveryFailureNone, false
	}
}

func discoveryContextDiagnostic(kind connectorcontract.DiscoveryFailureKind) string {
	if kind == connectorcontract.DiscoveryFailureTimeout {
		return "model discovery timed out"
	}
	return "model discovery canceled"
}

func containsSensitiveDiscoveryText(guard *sensitiveGuard, value string) bool {
	data := []byte(value)
	matched := guard.Contains(data)
	clear(data)
	return matched
}

func modelsPageURL(catalogURL, cursor string) (string, error) {
	parsed, err := url.Parse(catalogURL)
	if err != nil {
		return "", err
	}
	query := parsed.Query()
	query.Set("limit", "100")
	if cursor != "" {
		query.Set("after_id", cursor)
	}
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

func parseModelsPage(body []byte) ([]connectorcontract.DiscoveredModel, bool, string, error) {
	root, err := strictObject(body)
	if discoverydiag.ReportsError(root["error"]) {
		return nil, false, "", discoverydiag.ErrReported
	}
	if err != nil {
		return nil, false, "", ErrInvalidResponse
	}
	var entries []map[string]json.RawMessage
	if json.Unmarshal(root["data"], &entries) != nil || entries == nil || len(entries) > 100 {
		return nil, false, "", ErrInvalidResponse
	}
	// Some compatible catalogs omit pagination metadata. A full requested
	// page still needs a follow-up before replacing a complete catalog.
	hasMore := len(entries) == 100
	if raw, ok := root["has_more"]; ok {
		switch string(bytes.TrimSpace(raw)) {
		case "true":
			hasMore = true
		case "false":
			hasMore = false
		default:
			return nil, false, "", ErrInvalidResponse
		}
	}
	models := make([]connectorcontract.DiscoveredModel, 0, len(entries))
	for _, entry := range entries {
		var id, kind string
		if json.Unmarshal(entry["id"], &id) != nil || !validOpaqueRunes(id, 512, true) {
			return nil, false, "", ErrInvalidResponse
		}
		if raw, ok := entry["type"]; ok && (json.Unmarshal(raw, &kind) != nil || kind != "model") {
			return nil, false, "", ErrInvalidResponse
		}
		models = append(models, connectorcontract.DiscoveredModel{ID: id, Provider: "anthropic"})
	}
	var firstID, lastID string
	if len(models) != 0 {
		firstID, lastID = models[0].ID, models[len(models)-1].ID
	}
	if !matchesPageAnchor(root["first_id"], firstID) || !matchesPageAnchor(root["last_id"], lastID) ||
		hasMore && (lastID == "" || len(lastID) > MaxCursorBytes) {
		return nil, false, "", ErrInvalidResponse
	}
	return models, hasMore, lastID, nil
}

func matchesPageAnchor(raw json.RawMessage, expected string) bool {
	if raw == nil {
		return true
	}
	if expected == "" {
		return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
	}
	var anchor string
	return json.Unmarshal(raw, &anchor) == nil && anchor == expected
}

func nilEndpointClient(client backend.EndpointClient) bool {
	if client == nil {
		return true
	}
	value := reflect.ValueOf(client)
	switch value.Kind() {
	case reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Pointer, reflect.Slice:
		return value.IsNil()
	default:
		return false
	}
}
