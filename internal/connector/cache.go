package connector

import (
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/gateway"
)

// ChatCacheMapping describes local conversion of an ordinary top-level
// cache_control marker. A native Chat service can pass it through, but the
// provider's behavior and cache hits cannot be inferred from that fact.
func ChatCacheMapping(kind contract.Type, model string, services []contract.NativeService) string {
	mapping := "inactive"
	for _, service := range services {
		switch service {
		case contract.NativeServiceGatewayText:
			if !kind.AISDKGateway() {
				return "unknown"
			}
			if gateway.SupportsCacheControl(model) {
				return "supported"
			}
			mapping = "unsupported"
		case contract.NativeServiceChatCompletions:
			return "unknown"
		case contract.NativeServiceAnthropicMessages, contract.NativeServiceResponses, contract.NativeServiceGeminiGenerateContent:
			mapping = "unsupported"
		}
	}
	return mapping
}
