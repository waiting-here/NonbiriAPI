package migration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

type legacyGatewayPolicy struct {
	Adapter         string   `json:"adapter"`
	Efforts         []string `json:"efforts"`
	MaxOutputTokens int64    `json:"max_output_tokens"`
	Storage         string   `json:"storage"`
	Cache           string   `json:"cache"`
}

type gatewayTargetVendor uint8

const (
	gatewayVendorGeneric gatewayTargetVendor = iota
	gatewayVendorAnthropic
	gatewayVendorOpenAI
)

func auditGatewayModelCapabilities(ctx context.Context, q queryer, changes *[]string) error {
	rows, err := q.QueryContext(ctx, "SELECT base_url, model, policy_json FROM gateway_model_capabilities ORDER BY id")
	if err != nil {
		return err
	}
	defer rows.Close()
	var problems []string
	for row := 1; rows.Next(); row++ {
		if row > 128 {
			return operatorMessage("offline upgrade: gateway_model_capabilities exceeds the legacy limit of 128 declarations")
		}
		var baseURL, model, rawPolicy string
		if err := rows.Scan(&baseURL, &model, &rawPolicy); err != nil {
			return err
		}
		var policy legacyGatewayPolicy
		if err := validateRetirableGatewayRow(baseURL, model, rawPolicy, &policy); err != nil {
			problems = append(problems, fmt.Sprintf("row %d: %s", row, err))
			continue
		}
		if changes != nil {
			*changes = append(*changes, gatewayChange(row, policy))
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	if len(problems) != 0 {
		return operatorMessage("gateway_model_capabilities (ordered by id): " + strings.Join(problems, " | "))
	}
	return nil
}

// Describe approved behavior changes without copying endpoint URLs, model IDs
// or raw policies to the upgrade log. Row numbers follow the ordered query.
func gatewayChange(row int, p legacyGatewayPolicy) string {
	changes := []string{fmt.Sprintf("row %d (ordered by id)", row)}
	if p.MaxOutputTokens != 0 {
		changes = append(changes, fmt.Sprintf("budgets above %d are now forwarded without a local cap", p.MaxOutputTokens))
	}
	if p.Adapter == "anthropic_always_adaptive" {
		changes = append(changes, "omitting reasoning_effort no longer forces adaptive thinking or blocks sampling and forced tools")
	}
	if strings.HasPrefix(p.Adapter, "anthropic_") {
		changes = append(changes, "v3 reasoning_effort=none disables thinking and v4 forwards standard reasoning values")
		if p.Cache != "anthropic_explicit" {
			changes = append(changes, "explicit cache_control is now accepted on eligible prompt blocks")
		}
	} else {
		changes = append(changes, "OpenAI reasoning controls are no longer forced when reasoning_effort is omitted")
		if p.Adapter == "openai_chat" {
			changes = append(changes, "reasoning_effort=max is now forwarded")
		}
	}
	return strings.Join(changes, ". ")
}

func validateRetirableGatewayRow(baseURL, model, rawPolicy string, policy *legacyGatewayPolicy) error {
	u, err := url.Parse(baseURL)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.TrimSpace(baseURL) != baseURL || len(baseURL) > 8192 {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains an invalid base_url; inspect stored declarations before upgrading")
	}
	if model == "" || strings.TrimSpace(model) != model || !utf8.ValidString(model) || utf8.RuneCountInString(model) > 512 || strings.ContainsFunc(model, unicode.IsControl) {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains an invalid model identifier; inspect stored declarations before upgrading")
	}
	if len(rawPolicy) > 65536 || strictjson.ValidateObject([]byte(rawPolicy)) != nil {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains a malformed policy_json object; inspect stored declarations before upgrading")
	}
	dec := json.NewDecoder(bytes.NewReader([]byte(rawPolicy)))
	dec.DisallowUnknownFields()
	if dec.Decode(policy) != nil {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains an unrecognized capability field; inspect stored declarations before upgrading")
	}
	p := *policy
	if p.MaxOutputTokens < 0 || p.MaxOutputTokens > 2147483647 {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains an out-of-range max_output_tokens value; inspect stored declarations before upgrading")
	}
	if p.Storage == "omit_false" {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains lossy omit_false storage policy; v1.5.1 no longer drops explicit store=false controls silently")
	}
	if p.MaxOutputTokens == 1 {
		return operatorMessage("offline upgrade: gateway_model_capabilities contains max_output_tokens=1; v1.5.1 removes per-model Gateway token caps rather than enforcing a 1-token limit")
	}

	vendor, normalizedModel := classifyGatewayUpstreamModel(model)
	switch vendor {
	case gatewayVendorAnthropic:
		return validateAnthropicGatewayRow(normalizedModel, p)
	case gatewayVendorOpenAI:
		return validateOpenAIGatewayRow(p)
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities assigns vendor-specific Gateway controls to a model without a standard anthropic/ or openai/ prefix; v1.5.1 derives vendor controls strictly from standard upstream model prefixes")
	}
}

func validateAnthropicGatewayRow(normalizedModel string, p legacyGatewayPolicy) error {
	switch p.Adapter {
	case "anthropic_adaptive", "anthropic_always_adaptive", "anthropic_effort":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities assigns a non-Anthropic adapter to an Anthropic Gateway model; review affected bindings before upgrading")
	}
	switch p.Storage {
	case "", "reject":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities enables unsupported storage mapping on an Anthropic Gateway model; v1.5.1 rejects store on Anthropic targets")
	}
	switch p.Cache {
	case "", "reject", "anthropic_explicit":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities uses non-explicit root cache mapping; v1.5.1 lowers Anthropic Gateway cache markers onto the final eligible prompt block")
	}
	switch p.MaxOutputTokens {
	case 64000, 128000:
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities configures a custom max_output_tokens ceiling; v1.5.1 forwards caller output budgets without a per-model Gateway cap")
	}

	if p.Adapter == "anthropic_effort" {
		if isClaudeOpus45Model(normalizedModel) && equalUniqueStrings(p.Efforts, []string{"low", "medium", "high"}) {
			return nil
		}
		return operatorMessage("offline upgrade: gateway_model_capabilities restricts Anthropic reasoning mode or efforts in a way that differs from v1.5.1 on-demand reasoning; review affected models before upgrading")
	}

	if !anthropicSupportsAdaptiveInV151(normalizedModel) {
		return operatorMessage("offline upgrade: gateway_model_capabilities restricts Anthropic reasoning mode or efforts in a way that differs from v1.5.1 on-demand reasoning; review affected models before upgrading")
	}
	if isAnthropicFourEffortModel(normalizedModel) {
		if equalUniqueStrings(p.Efforts, []string{"low", "medium", "high", "max"}) {
			return nil
		}
		return operatorMessage("offline upgrade: gateway_model_capabilities configures an effort set that differs from v1.5.1 Anthropic reasoning support; review affected models before upgrading")
	}
	if (p.Adapter == "anthropic_always_adaptive" && equalUniqueStrings(p.Efforts, []string{"low", "medium", "high", "xhigh", "max"})) ||
		(p.Adapter != "anthropic_always_adaptive" && equalUniqueStrings(p.Efforts, []string{"low", "medium", "high", "max"})) {
		return nil
	}
	return operatorMessage("offline upgrade: gateway_model_capabilities configures a cropped effort subset that differs from v1.5.1 Anthropic reasoning support; review affected models before upgrading")
}

func validateOpenAIGatewayRow(p legacyGatewayPolicy) error {
	switch p.Adapter {
	case "openai_chat", "openai_responses":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities assigns a non-OpenAI adapter to an OpenAI Gateway model; review affected bindings before upgrading")
	}
	switch p.Storage {
	case "openai":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities rejects store on an OpenAI Gateway model; v1.5.1 maps store to providerOptions.openai.store on openai/ targets")
	}
	switch p.Cache {
	case "", "reject":
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities enables Anthropic cache mapping on an OpenAI Gateway model; review affected bindings before upgrading")
	}
	switch p.MaxOutputTokens {
	case 0, 128000:
	default:
		return operatorMessage("offline upgrade: gateway_model_capabilities configures a custom max_output_tokens ceiling; v1.5.1 forwards caller output budgets without a per-model Gateway cap")
	}
	fullEfforts := []string{"none", "minimal", "low", "medium", "high", "xhigh"}
	if p.Adapter == "openai_responses" {
		fullEfforts = append(fullEfforts, "max")
	}
	if equalUniqueStrings(p.Efforts, fullEfforts) {
		return nil
	}
	return operatorMessage("offline upgrade: gateway_model_capabilities configures a restricted OpenAI effort subset that differs from v1.5.1 reasoning support; review affected models before upgrading")
}

func classifyGatewayUpstreamModel(upstreamModel string) (gatewayTargetVendor, string) {
	trimmed := strings.TrimSpace(upstreamModel)
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "anthropic/") && len(trimmed) > len("anthropic/") {
		return gatewayVendorAnthropic, normalizeGatewayAnthropicModel(trimmed[len("anthropic/"):])
	}
	if strings.HasPrefix(lower, "bedrock/") {
		rest := lower[len("bedrock/"):]
		for _, prefix := range []string{"anthropic.", "us.anthropic.", "eu.anthropic.", "apac.anthropic.", "global.anthropic."} {
			if strings.HasPrefix(rest, prefix) && len(rest) > len(prefix) {
				return gatewayVendorAnthropic, normalizeGatewayAnthropicModel(rest[len(prefix):])
			}
		}
	}
	if strings.HasPrefix(lower, "openai/") && len(trimmed) > len("openai/") {
		return gatewayVendorOpenAI, strings.ReplaceAll(lower[len("openai/"):], ".", "-")
	}
	return gatewayVendorGeneric, ""
}

func normalizeGatewayAnthropicModel(raw string) string {
	m := strings.ToLower(strings.TrimSpace(raw))
	if at := strings.IndexByte(m, '@'); at > 0 {
		m = m[:at]
	}
	if colon := strings.IndexByte(m, ':'); colon > 0 {
		m = m[:colon]
	}
	return strings.ReplaceAll(m, ".", "-")
}

func isClaudeOpus45Model(normalizedModel string) bool {
	return normalizedModel == "claude-opus-4-5" || strings.HasPrefix(normalizedModel, "claude-opus-4-5-")
}

func anthropicSupportsAdaptiveInV151(normalizedModel string) bool {
	if isClaudeOpus45Model(normalizedModel) {
		return false
	}
	switch {
	case normalizedModel == "claude-2" || strings.HasPrefix(normalizedModel, "claude-2-"),
		normalizedModel == "claude-instant" || strings.HasPrefix(normalizedModel, "claude-instant-"),
		normalizedModel == "claude-3" || strings.HasPrefix(normalizedModel, "claude-3-"),
		normalizedModel == "claude-opus-4",
		normalizedModel == "claude-sonnet-4",
		normalizedModel == "claude-haiku-4":
		return false
	case strings.HasPrefix(normalizedModel, "claude-opus-4-"):
		minor, ok := parseAnthropicMinor(strings.TrimPrefix(normalizedModel, "claude-opus-4-"))
		return ok && minor >= 6
	case strings.HasPrefix(normalizedModel, "claude-sonnet-4-"):
		minor, ok := parseAnthropicMinor(strings.TrimPrefix(normalizedModel, "claude-sonnet-4-"))
		return ok && minor >= 6
	case strings.HasPrefix(normalizedModel, "claude-haiku-4-"):
		minor, ok := parseAnthropicMinor(strings.TrimPrefix(normalizedModel, "claude-haiku-4-"))
		return ok && minor >= 6
	}
	return true
}

func isAnthropicFourEffortModel(normalizedModel string) bool {
	for _, prefix := range []string{"claude-opus-4-", "claude-sonnet-4-", "claude-haiku-4-"} {
		if strings.HasPrefix(normalizedModel, prefix) {
			minor, ok := parseAnthropicMinor(strings.TrimPrefix(normalizedModel, prefix))
			return ok && minor == 6
		}
	}
	return false
}

func parseAnthropicMinor(rest string) (int, bool) {
	seg, _, _ := strings.Cut(rest, "-")
	if len(seg) < 1 || len(seg) > 2 {
		return 0, false
	}
	for i := 0; i < len(seg); i++ {
		if seg[i] < '0' || seg[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(seg)
	return n, err == nil
}

func equalUniqueStrings(actual, want []string) bool {
	if len(actual) != len(want) {
		return false
	}
	allowed := make(map[string]bool, len(want))
	for _, item := range want {
		allowed[item] = true
	}
	seen := make(map[string]bool, len(actual))
	for _, item := range actual {
		if !allowed[item] || seen[item] {
			return false
		}
		seen[item] = true
	}
	return true
}
