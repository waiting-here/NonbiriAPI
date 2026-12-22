package routing

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/connector"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
)

// ModelSupplyTx is for the owner's explicit readiness check. It runs in the
// caller's read snapshot and returns no physical candidate data. Inference
// still performs its own admission checks before selecting any target.
func ModelSupplyTx(ctx context.Context, tx *sql.Tx, ownerUserID int64, fullName string) (LogicalPreflight, modeltype.Set, error) {
	if ctx == nil || tx == nil || ownerUserID <= 0 || fullName == "" {
		return LogicalPreflight{}, nil, ErrInvalidIdentity
	}
	facts, err := readModelByName(ctx, tx, ownerUserID, fullName)
	if err != nil {
		return LogicalPreflight{}, nil, err
	}
	candidates, err := readCandidates(ctx, tx, ownerUserID, facts.id)
	if err != nil {
		return LogicalPreflight{}, nil, err
	}
	usable := modeltype.Set{}
	for _, op := range facts.modelTypes {
		for _, candidate := range candidates {
			routes, err := connector.ResolveServiceRoutes(contract.Type(candidate.connectorType), candidate.nativeServices, candidate.rerankFormat, op)
			if errors.Is(err, connector.ErrNoServiceRoute) {
				continue
			}
			if err != nil {
				return LogicalPreflight{}, nil, err
			}
			if len(routes) > 0 {
				usable = append(usable, op)
				break
			}
		}
	}
	return logicalPreflight(facts), usable, nil
}
