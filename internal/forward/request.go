package forward

import (
	"io"
	"log/slog"

	"github.com/waiting-here/NonbiriAPI/internal/connector"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

// validatedRequest owns exactly one protocol snapshot. Metadata and capability
// checks cannot cause a chat policy to read or transform embedding input.
type validatedRequest struct {
	operation                       contract.Operation
	chat                            *openai.ChatRequest
	embedding                       *openai.EmbeddingRequest
	image                           *openai.ImageRequest
	decision                        *openai.DecisionRequest
	inference                       *openai.InferenceRequest
	Model                           string
	Stream                          bool
	roleSnapshot                    *rolepolicy.Policy
	transportRule                   transportpolicy.Rule
	autoIgnoreUnsupportedParameters bool
	policyRevision                  int64
	policyModelID                   int64
	policyDecisionNow               int64
	personalPolicy                  *PersonalPreflight
	personalAdaptation              *requestadaptation.Snapshot
	excluded                        []string
}

func (*validatedRequest) String() string       { return "[redacted forward request]" }
func (*validatedRequest) GoString() string     { return "[redacted forward request]" }
func (*validatedRequest) LogValue() slog.Value { return slog.StringValue("[redacted forward request]") }

func chatRequest(request *openai.ChatRequest) *validatedRequest {
	if request == nil {
		return nil
	}
	return &validatedRequest{operation: contract.OperationChatCompletions, chat: request, Model: request.Model, Stream: request.Stream}
}

func embeddingRequest(request *openai.EmbeddingRequest) *validatedRequest {
	if request == nil {
		return nil
	}
	return &validatedRequest{operation: contract.OperationEmbeddings, embedding: request, Model: request.Model}
}

func imageRequest(request *openai.ImageRequest) *validatedRequest {
	if request == nil {
		return nil
	}
	return &validatedRequest{operation: contract.OperationImagesGenerations, image: request, Model: request.Model, Stream: request.Stream}
}

func decisionRequest(request *openai.DecisionRequest) *validatedRequest {
	if request == nil {
		return nil
	}
	return &validatedRequest{operation: contract.OperationDecisions, decision: request, Model: request.Model}
}

func inferenceRequest(request *openai.InferenceRequest) *validatedRequest {
	if request == nil {
		return nil
	}
	return &validatedRequest{operation: request.Operation(), inference: request, Model: request.Model, Stream: request.Stream}
}

func decodeRequest(body io.Reader, operation contract.Operation, limit int64) (*validatedRequest, error) {
	if contract.IsHTTPInference(operation) {
		request, err := openai.DecodeInferenceRequest(body, operation, limit)
		return inferenceRequest(request), err
	}
	switch operation {
	case contract.OperationChatCompletions:
		request, err := openai.DecodeChatRequest(body, limit)
		return chatRequest(request), err
	case contract.OperationEmbeddings:
		request, err := openai.DecodeEmbeddingRequest(body, limit)
		return embeddingRequest(request), err
	case contract.OperationImagesGenerations:
		request, err := openai.DecodeImageRequest(body, limit)
		return imageRequest(request), err
	case contract.OperationDecisions:
		request, err := openai.DecodeDecisionRequest(body, limit)
		return decisionRequest(request), err
	default:
		return nil, openai.ErrInvalidRequest
	}
}

func (r *validatedRequest) valid() bool {
	if r == nil {
		return false
	}
	if r.inference != nil {
		return r.chat == nil && r.embedding == nil && r.image == nil && r.decision == nil && r.operation == r.inference.Operation() && r.Model == r.inference.Model && r.Stream == r.inference.Stream
	}
	if r.operation == contract.OperationDecisions {
		return r.decision != nil && r.chat == nil && r.embedding == nil && r.image == nil && r.Model == r.decision.Model && !r.Stream
	}
	if r.decision != nil {
		return false
	}
	switch r.operation {
	case contract.OperationChatCompletions:
		return r.chat != nil && r.embedding == nil && r.image == nil && r.Model == r.chat.Model && r.Stream == r.chat.Stream
	case contract.OperationEmbeddings:
		return r.chat == nil && r.embedding != nil && r.image == nil && r.Model == r.embedding.Model && !r.Stream
	case contract.OperationImagesGenerations:
		return r.chat == nil && r.embedding == nil && r.image != nil && r.Model == r.image.Model && r.Stream == r.image.Stream
	default:
		return false
	}
}

func (r *validatedRequest) Clear() {
	if r == nil {
		return
	}
	r.personalAdaptation.Clear()
	r.chat.Clear()
	r.embedding.Clear()
	r.image.Clear()
	r.decision.Clear()
	r.inference.Clear()
	*r = validatedRequest{}
}

// The caller keeps the prepared source alive until this physical attempt finishes.
// Logical authority, adaptation secrets and role metadata stay with the prepared request.
func (r *validatedRequest) borrowForAttempt() *validatedRequest {
	if !r.valid() {
		return nil
	}
	switch {
	case r.inference != nil:
		return inferenceRequest(r.inference.BorrowForAttempt())
	case r.chat != nil:
		return chatRequest(r.chat.BorrowForAttempt())
	case r.image != nil:
		return imageRequest(r.image.BorrowForAttempt())
	case r.decision != nil:
		return decisionRequest(r.decision.BorrowForAttempt())
	default:
		return embeddingRequest(r.embedding.BorrowForAttempt())
	}
}

func (r *validatedRequest) cloneWithPolicy() *validatedRequest {
	result := r.borrowForAttempt()
	if result != nil {
		r.copyMetadata(result)
	}
	return result
}

func (r *validatedRequest) copyMetadata(result *validatedRequest) {
	result.policyModelID, result.policyDecisionNow = r.policyModelID, r.policyDecisionNow
	result.personalPolicy = r.personalPolicy
	if r.roleSnapshot != nil {
		policy := r.roleSnapshot.Clone()
		result.roleSnapshot = &policy
	}
	if r.personalAdaptation != nil {
		snapshot := r.personalAdaptation.Clone()
		result.personalAdaptation = &snapshot
	}
	result.autoIgnoreUnsupportedParameters = r.autoIgnoreUnsupportedParameters
	result.policyRevision = r.policyRevision
	result.transportRule = r.transportRule
	result.excluded = append([]string(nil), r.excluded...)
}

func (r *validatedRequest) excludeFields(fields []string) error {
	if !r.valid() {
		return openai.ErrInvalidRequest
	}
	var err error
	if r.inference != nil {
		err = r.inference.ExcludeFields(fields)
	} else if r.chat != nil {
		err = r.chat.ExcludeFields(fields)
	} else if r.image != nil {
		err = r.image.ExcludeFields(fields)
	} else if r.decision != nil {
		err = r.decision.ExcludeFields(fields)
	} else {
		err = r.embedding.ExcludeFields(fields)
	}
	if err == nil {
		r.excluded = append([]string(nil), fields...)
	}
	return err
}

func (r *validatedRequest) supports(registry *connector.Registry, kind contract.Type) bool {
	if r.valid() && r.inference != nil {
		return registry.SupportsInferenceRequest(kind, r.inference)
	}
	if r.valid() && r.decision != nil {
		return registry.SupportsDecisionRequest(kind, r.decision)
	}
	return r.valid() && (r.chat == nil || r.chat.SupportsRolePassthrough(string(kind))) && registry.SupportsOperationRequest(kind, r.operation, r.chat, r.embedding, r.image)
}

func (r *validatedRequest) bodyLimit() int64 {
	if r.inference != nil {
		return r.inference.RequestBodyLimit()
	}
	if r.chat != nil {
		return r.chat.RequestBodyLimit()
	}
	if r.image != nil {
		return r.image.RequestBodyLimit()
	}
	if r.decision != nil {
		return r.decision.RequestBodyLimit()
	}
	return r.embedding.RequestBodyLimit()
}

func (r *validatedRequest) checkTarget(registry *connector.Registry, target contract.Target, policy contract.AttemptPolicy) error {
	if !r.valid() {
		return openai.ErrInvalidRequest
	}
	if r.inference != nil {
		return registry.CheckInferenceTarget(target, r.inference, policy)
	}
	if r.decision != nil {
		return registry.CheckDecisionTarget(target, r.decision, policy)
	}
	if r.chat != nil && !r.chat.SupportsRolePassthrough(string(target.Type())) {
		return &contract.RequestRejection{Stage: "role preflight", Field: "messages", Reason: "role cannot be passed through to this connector"}
	}
	return registry.CheckTargetRequest(target, r.operation, r.chat, r.embedding, policy, r.image)
}
