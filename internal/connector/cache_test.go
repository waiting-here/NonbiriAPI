package connector

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestChatCacheMappingIsServiceAndProfileSpecific(t *testing.T) {
	for _, kind := range []contract.Type{contract.TypeAISDKGatewayV3, contract.TypeAISDKGatewayV4} {
		for model, want := range map[string]string{"anthropic/model": "supported", "Bedrock/US.anthropic.claude": "supported", "anthropic/": "unsupported", "google/model": "unsupported", "openai/anthropic/model": "unsupported"} {
			if got := ChatCacheMapping(kind, model, []contract.NativeService{contract.NativeServiceGatewayText}); got != want {
				t.Errorf("%s %s got %s", kind, model, got)
			}
		}
	}
	for _, tc := range []struct {
		services []contract.NativeService
		want     string
	}{
		{nil, "inactive"},
		{[]contract.NativeService{contract.NativeServiceEmbeddings}, "inactive"},
		{[]contract.NativeService{contract.NativeServiceResponses}, "unsupported"},
		{[]contract.NativeService{contract.NativeServiceAnthropicMessages}, "unsupported"},
		{[]contract.NativeService{contract.NativeServiceGeminiGenerateContent}, "unsupported"},
		{[]contract.NativeService{contract.NativeServiceResponses, contract.NativeServiceChatCompletions}, "unknown"},
	} {
		if got := ChatCacheMapping(contract.TypeOpenAICompatible, "anthropic/model", tc.services); got != tc.want {
			t.Errorf("services %v got %s", tc.services, got)
		}
	}
}
