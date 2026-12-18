package donation

import (
	"context"
	"database/sql"
	"math"
	"net/http"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func useMutationTarget(role reviewerRole, action string, input UsePatch) (string, string, error) {
	method, route := http.MethodPatch, routeOwnerUse
	switch action {
	case "rerank_path":
		route = useRoute(role) + "/{useId}"
		if role == recurringOwner || input.RerankPathOverride == nil || input.Enabled != nil || input.DiscoveryEnabled != nil {
			return "", "", ErrInvalidRequest
		}
		if path := *input.RerankPathOverride; path != nil && contract.ValidateRerankPath(*path) != nil {
			return "", "", ErrInvalidRequest
		}
	case "patch":
		if role != recurringOwner || input.Enabled == nil && input.DiscoveryEnabled == nil {
			return "", "", ErrInvalidRequest
		}
	case "cancel":
		method, route = http.MethodDelete, routeOwnerUse+"/pending"
		if role != recurringOwner {
			return "", "", ErrForbidden
		}
	case "release_rate_limit":
		method, route = http.MethodPost, useRoute(role)+"/{useId}/rate-limit-release"
	case "reset":
		method = http.MethodPost
		route = useRoute(role) + "/{useId}/failure-streak-reset"
	default:
		return "", "", ErrInvalidRequest
	}
	return method, route, nil
}

func (a useAccess) actorKind() string {
	if a.role == recurringOwner {
		return "user"
	}
	return a.scope.AuditRole(a.role == reviewerAdmin)
}

func (a useAccess) mutationTarget(ctx context.Context, tx *sql.Tx, donationID, useID, now int64) (useTarget, error) {
	if a.role != recurringOwner {
		allowed, err := keyManagementAllowedTx(ctx, tx, a.role, a.actorID)
		if err != nil {
			return useTarget{}, err
		}
		if !allowed {
			return useTarget{}, ErrForbidden
		}
		if err := requireManagedDonationTx(ctx, tx, a.role, donationID, now); err != nil {
			return useTarget{}, err
		}
	}
	return readUseTargetTx(ctx, tx, a, donationID, useID, now)
}

func (s *Service) mutateUse(ctx context.Context, role reviewerRole, actorID, donationID, useID int64, input UsePatch, action string, mutation resources.ControlMutation) (resources.MutationResult[Use], error) {
	var empty resources.MutationResult[Use]
	method, route, err := useMutationTarget(role, action, input)
	if err != nil {
		return empty, err
	}
	if ctx == nil || input.ExpectedRevision <= 0 || input.ExpectedRevision == math.MaxInt64 || !validScopedMutation(ctx, mutation, method, route, donationID, useID) {
		return empty, ErrInvalidRequest
	}
	tx, access, err := s.beginUseTx(ctx, role, actorID, donationID, false)
	if err != nil {
		return empty, err
	}
	committed := false
	defer finishTx(tx, &committed)
	now, err := s.nowUnix()
	if err != nil {
		return empty, err
	}
	target, err := access.mutationTarget(ctx, tx, donationID, useID, now)
	if err != nil {
		return empty, err
	}
	decision, err := beginMutation(ctx, tx, access.actorKind(), access.actorID, idempotency.ScopeDonation, mutation, now)
	if err != nil {
		return empty, err
	}
	if decision.Kind == idempotency.Replay {
		return replay[Use](decision)
	}
	if !target.active || target.revision != input.ExpectedRevision {
		return empty, ErrConflict
	}
	revision, pending, approved := target.revision, target.pending, target.approved
	var result sql.Result
	var resetReceipt *ServiceFailureReset
	switch action {
	case "rerank_path":
		var native int64
		var kind contract.Type
		if err := tx.QueryRowContext(ctx, "SELECT u.native_service_bit,dk.connector_type FROM donation_uses u JOIN donation_keys dk ON dk.id=u.donation_key_id WHERE u.id=?", useID).Scan(&native, &kind); err != nil {
			return empty, err
		}
		services, err := contract.NativeServicesFromMask(native)
		if err != nil || !services.Has(contract.NativeServiceRerank) || !contract.SupportsRerankPath(kind) {
			return empty, ErrInvalidRequest
		}
		result, err = tx.ExecContext(ctx, "UPDATE donation_uses SET rerank_path_override=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?", *input.RerankPathOverride, now, useID, revision)
	case "patch":
		if input.DiscoveryEnabled != nil && *input.DiscoveryEnabled {
			var hasSource bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM donation_use_revisions r WHERE r.use_id=? AND (r.id=? OR r.id=?) AND r.discovery_source_revision_id IS NOT NULL)`, useID, pending, approved).Scan(&hasSource); err != nil {
				return empty, err
			}
			if !hasSource {
				return empty, ErrConflict
			}
		}
		result, err = tx.ExecContext(ctx, `UPDATE donation_uses SET enabled=COALESCE(?,enabled),discovery_enabled=COALESCE(?,discovery_enabled),revision=revision+1,updated_at=? WHERE id=? AND revision=?`, input.Enabled, input.DiscoveryEnabled, now, useID, revision)
	case "cancel":
		if !pending.Valid {
			return empty, ErrConflict
		}
		result, err = tx.ExecContext(ctx, `UPDATE donation_use_revisions SET review_state='cancelled',review_reason='',reviewed_at=? WHERE id=? AND use_id=? AND review_state='pending'`, now, pending.Int64, useID)
		if err != nil {
			return empty, err
		}
		if err := requireOne(result); err != nil {
			return empty, err
		}
		result, err = tx.ExecContext(ctx, `UPDATE donation_uses SET current_pending_revision_id=NULL,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND current_pending_revision_id=?`, now, useID, revision, pending.Int64)
	case "release_rate_limit":
		if err := releaseUseRateLimitTx(ctx, tx, useID, now); err != nil {
			return empty, err
		}
		result, err = tx.ExecContext(ctx, `UPDATE donation_uses SET revision=revision+1,updated_at=? WHERE id=? AND revision=?`, now, useID, revision)
	case "reset":
		receipt, err := resetUseTx(ctx, tx, useID, revision, now)
		if err != nil {
			return empty, err
		}
		resetReceipt = &receipt
		// The shared reset already advanced this use revision.
		result = nil
	}
	if err != nil {
		return empty, err
	}
	if action != "reset" {
		if err := requireOne(result); err != nil {
			return empty, err
		}
	}
	if action == "cancel" {
		if err := retireUseRevisionVersionTx(ctx, tx, pending.Int64, now); err != nil {
			return empty, err
		}
	}
	value, err := readOneUseTx(ctx, tx, access, donationID, useID, now)
	if err != nil {
		return empty, err
	}
	value.FailureReset = resetReceipt
	out, err := finishJSON(ctx, tx, decision, http.StatusOK, value)
	if err != nil {
		return empty, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return empty, err
	}
	return out, nil
}
