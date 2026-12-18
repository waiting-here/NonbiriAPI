package donation

import (
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

// Path overrides use the established session-only management route boundary.
func readRerankPath(w http.ResponseWriter, r *http.Request) (UsePatch, map[string]any, bool) {
	if _, caller := authz.StewardCallerFromContext(r.Context()); caller {
		writeDonationError(w, ErrForbidden)
		return UsePatch{}, nil, false
	}
	var wire struct {
		ExpectedRevision   requiredField[string] `json:"expected_revision"`
		RerankPathOverride nullableField[string] `json:"rerank_path_override"`
	}
	if !decodeStrictObject(w, r, &wire) {
		return UsePatch{}, nil, false
	}
	revision, err := requiredRevision(wire.ExpectedRevision)
	if err != nil || !wire.RerankPathOverride.Set {
		writeDonationError(w, ErrInvalidRequest)
		return UsePatch{}, nil, false
	}
	canonical := map[string]any{"expected_revision": wire.ExpectedRevision.Value, "rerank_path_override": wire.RerankPathOverride.Value}
	return UsePatch{ExpectedRevision: revision, RerankPathOverride: &wire.RerankPathOverride.Value}, canonical, true
}
