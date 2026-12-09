package forward

import (
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

func continuationID(request *validatedRequest) (string, error) {
	var id string
	var valid bool
	switch {
	case request.chat != nil:
		id, valid = request.chat.ContinuationID()
	case request.inference != nil:
		id, valid = request.inference.ContinuationID()
	default:
		return "", nil
	}
	if !valid {
		return "", continuationRejection()
	}
	return id, nil
}

func continuationRejection() error {
	return &openai.ValidationError{Detail: requestattempt.NewDetail("messages", "provider continuation requires the original permitted model connection")}
}
