package forward

import (
	"errors"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

type parameterRejection struct {
	error
	source string
}

func (e *parameterRejection) Unwrap() error { return e.error }

// Only identify a source we actually observed. An unused default does not
// change the caller's field. The response boundary validates the closed set
// of public fields again and never serializes an adaptation path.
func (c RouteCandidate) withParameterOrigin(r *validatedRequest, err error) error {
	var rejected *contract.RequestRejection
	if !errors.As(err, &rejected) || r.chat == nil && r.inference == nil {
		return err
	}
	root, _, _ := strings.Cut(rejected.Field, ".")
	if i := strings.IndexByte(root, '['); i >= 0 {
		root = root[:i]
	}
	if r.inference != nil && root == "reasoning_effort" {
		root = "reasoning"
	}
	if c.prepared != nil && c.prepared.configured[root] {
		source := "personal_setting"
		if c.DonationKeyID > 0 {
			source = "charity_setting"
		}
		return &parameterRejection{error: err, source: source}
	}
	if r.chat != nil && r.chat.HasTopLevelField(root) || r.inference != nil && r.inference.HasTopLevelField(root) {
		return &parameterRejection{error: err, source: "client"}
	}
	return err
}
