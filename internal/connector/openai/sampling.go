package openai

import (
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

// SamplingFields describes only fields from the parsed top-level request.
// Invalid and null values are distinguished from both legal zero and absence.
// Values stay in the original JSON. This check never changes pass-through.
type SamplingFields struct {
	Present, Valid, GatewayValid contract.SamplingMask
}

func samplingFields(fields []jsonField) SamplingFields {
	var out SamplingFields
	for _, field := range fields {
		bit := contract.SamplingField(field.name)
		if bit == 0 {
			continue
		}
		out.Present |= bit
		if bit.ValidValue(field.value) {
			out.Valid |= bit
			out.GatewayValid |= bit
		} else if (bit == contract.SamplingTopK || bit == contract.SamplingSeed) && bit.ValidGatewayValue(field.value) {
			out.GatewayValid |= bit
		}
	}
	return out
}

func (r *ChatRequest) SamplingFields() SamplingFields { return samplingFields(r.fields) }
func (r *InferenceRequest) SamplingFields() SamplingFields {
	if r.operation != contract.OperationResponses {
		return SamplingFields{}
	}
	return samplingFields(r.fields)
}

// BorrowWithoutSampling keeps the manual exclusion list and message policy.
// Only the new view owns its field selection. The source still owns all bytes.
func (r *ChatRequest) BorrowWithoutSampling(mask contract.SamplingMask) *ChatRequest {
	view := r.BorrowForAttempt()
	if mask != 0 {
		view.fields = excludeRequestFields(view.fields, mask.Names(), true)
		view.requirements = projectCapabilities(view.fields, view.Stream, &r.requirements)
	}
	return view
}

func (r *InferenceRequest) BorrowWithoutSampling(mask contract.SamplingMask) *InferenceRequest {
	view := r.BorrowForAttempt()
	if mask != 0 && view.operation == contract.OperationResponses {
		view.fields = excludeRequestFields(view.fields, mask.Names(), true)
	}
	return view
}
