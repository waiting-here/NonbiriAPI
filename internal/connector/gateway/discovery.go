package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/discoverydiag"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

type ModelDiscoverer struct{}

func (ModelDiscoverer) Discover(ctx context.Context, input contract.DiscoveryInput) (result contract.DiscoveryResult) {
	defer input.Credential.Clear()
	result = contract.DiscoveryResult{Failure: contract.DiscoveryFailureProtocol, Diagnostic: "gateway model discovery unavailable"}
	defer func() {
		if ctx != nil && ctx.Err() != nil {
			result.Models = nil
			result.Diagnostic = "model discovery canceled"
			result.Failure = contract.DiscoveryFailureInterrupted
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				result.Failure = contract.DiscoveryFailureTimeout
			}
		}
	}()
	if ctx == nil || backend.IsNil(input.Backend) || !input.Target.Type().AISDKGateway() {
		return result
	}
	if ctx.Err() != nil {
		return result
	}
	client, err := backend.OpenDiscovery(input.Backend, input.Target.BaseURL())
	if err != nil {
		result.Failure = contract.DiscoveryFailureTransport
		return result
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, client.BaseURL(), nil)
	if err != nil {
		return result
	}
	plain, cipher, ok := input.Credential.Take()
	if !ok {
		return result
	}
	guard := openai.NewResponseGuard(plain, cipher)
	defer guard.Clear()
	setRequestHeaders(request, plain)
	clear(plain)
	clear(cipher)
	request = egress.WithResponseLimits(request, egress.ResponseLimits{JSONBytes: 4 << 20})
	response, err := client.Do(request)
	request.Header.Del("Authorization")
	if response != nil {
		result.ResponseReceived = true
		result.UpstreamStatus = response.StatusCode
		if response.Request != nil {
			response.Request.Header.Del("Authorization")
		}
		if response.Body != nil {
			defer response.Body.Close()
		}
	}
	if err != nil {
		result.Failure = contract.DiscoveryFailureTransport
		return result
	}
	if response == nil || response.Body == nil {
		return result
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		_ = (upstreamerror.Context{}).ReadResponse(ctx, response)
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
		result.Diagnostic = discoverydiag.ErrReported.Error()
		return result
	}
	if !validContentType(response, "application/json") {
		_ = (upstreamerror.Context{}).ReadResponse(ctx, response)
		return result
	}
	body, err := readBounded(response.Body, min(int64(4<<20), input.Backend.MaxResponseBytes()))
	if err != nil {
		return result
	}
	defer clear(body)
	defer func() {
		if result.Failure != contract.DiscoveryFailureNone && ctx.Err() == nil {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		}
	}()
	root, err := parseObject(body)
	if err != nil {
		return result
	}
	if discoverydiag.ReportsError(root["error"]) {
		result.Diagnostic = discoverydiag.ErrReported.Error()
		return result
	}
	var models []json.RawMessage
	if json.Unmarshal(root["models"], &models) != nil || models == nil || len(models) > 4096 {
		return result
	}
	result.Models = make([]contract.DiscoveredModel, 0, len(models))
	seen := map[string]bool{}
	for _, raw := range models {
		entry, err := parseObject(raw)
		if err != nil {
			result.Models = nil
			return result
		}
		var kind string
		if rawKind, present := entry["modelType"]; present && len(rawKind) > 0 && !isNull(rawKind) {
			var ok bool
			kind, ok = text(rawKind)
			if !ok {
				result.Models = nil
				return result
			}
			// Unrelated and future explicit catalog services are not inference candidates;
			// omitted or empty modelType remains available for explicit service selection.
			if kind != "" && kind != "language" && kind != "embedding" && kind != "image" && kind != "reranking" {
				continue
			}
		}
		if raw, present := entry["specification"]; present && !isNull(raw) {
			spec, err := parseObject(raw)
			version, ok := text(spec["specificationVersion"])
			if err != nil || !ok {
				result.Models = nil
				return result
			}
			if version != "v"+specificationVersion(input.Target.Type()) {
				continue
			}
		}
		id, ok := text(entry["id"])
		if !ok || !opaque(id, 512) || seen[id] || len(result.Models) >= 1000 {
			result.Models = nil
			return result
		}
		seen[id] = true
		provider, _, found := strings.Cut(id, "/")
		if !found || !opaque(provider, 64) {
			provider = "gateway"
		}
		projected, _ := json.Marshal(map[string]string{"id": id, "provider": provider})
		reflected := guard.ContainsJSON(projected, projected)
		clear(projected)
		if reflected {
			result.Models = nil
			return result
		}
		var services contract.NativeServiceSet
		if kind != "" {
			service := map[string]contract.NativeService{"language": contract.NativeServiceGatewayText, "embedding": contract.NativeServiceEmbeddings, "image": contract.NativeServiceImagesGenerations, "reranking": contract.NativeServiceRerank}[kind]
			services, _ = contract.ParseNativeServices([]contract.NativeService{service})
		}
		result.Models = append(result.Models, contract.DiscoveredModel{ID: id, Provider: provider, NativeServices: services})
	}
	result.Failure = contract.DiscoveryFailureNone
	result.Diagnostic = ""
	return result
}
