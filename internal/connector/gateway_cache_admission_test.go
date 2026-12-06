package connector

import (
	"errors"
	"strings"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

func TestGatewayToolArrayCacheAdmissionUsesExactTargetPolicy(t *testing.T) {
	registry := NewDefaultRegistry()
	request, err := openai.DecodeChatRequest(strings.NewReader(`{"model":"public","messages":[{"role":"assistant","content":null,"tool_calls":[{"id":"call-a","type":"function","function":{"name":"lookup","arguments":"{}"}}]},{"role":"tool","tool_call_id":"call-a","content":[{"type":"text","text":"result","cache_control":{"type":"ephemeral","ttl":"1h"}}]}]}`), openai.MaxRequestBodyBytes)
	if err != nil {
		t.Fatal(err)
	}
	defer request.Clear()
	if !request.Requirements().Capabilities().Has(contract.CapabilityPromptCache) || !request.Requirements().Capabilities().Has(contract.CapabilityTools) || !registry.SupportsRequest(contract.TypeAISDKGatewayV3, request) {
		t.Fatal("tool text array lost capabilities or Gateway syntax admission")
	}
	descriptor, ok := registry.Descriptor(contract.TypeAISDKGatewayV3)
	if !ok {
		t.Fatal("Gateway descriptor missing")
	}
	for _, verified := range []contract.Target{
		contract.NewTarget(contract.TypeAISDKGatewayV3, "https://gateway.example/native", "anthropic/claude-opus-5.5"),
		contract.NewTarget(contract.TypeAISDKGatewayV3, "https://other.example/native", "bedrock/anthropic.claude-sonnet-5-5-v1:0"),
	} {
		if err := descriptor.CheckTarget(verified, request, contract.AttemptPolicy{}); err != nil {
			t.Fatal(err)
		}
	}
	for _, target := range []contract.Target{
		contract.NewTarget(contract.TypeAISDKGatewayV3, "https://gateway.example/native", "openai/gpt-5.4"),
		contract.NewTarget(contract.TypeAISDKGatewayV3, "https://gateway.example/native", "google/gemini-3.8-pro"),
		contract.NewTarget(contract.TypeAISDKGatewayV3, "https://gateway.example/native", "custom-model"),
	} {
		err := descriptor.CheckTarget(target, request, contract.AttemptPolicy{})
		var rejection *contract.RequestRejection
		if !errors.As(err, &rejection) || rejection.Stage != "model preflight" || rejection.Field != "messages[role=tool].content[].cache_control" {
			t.Fatalf("wrong target rejection: %v", err)
		}
	}
	if registry.SupportsRequest(contract.TypeAnthropicCompatible, request) {
		t.Fatal("unverified prompt-cache connector was admitted")
	}
}
