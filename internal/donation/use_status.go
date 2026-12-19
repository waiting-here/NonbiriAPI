package donation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

type actionStatus struct {
	Status       string               `json:"status"`
	FailureReset *ServiceFailureReset `json:"failure_reset,omitempty"`
}

// Only a matching receipt confirms the original action. A miss with the same
// versions may still be in flight. A changed target requires a fresh decision.
func missingAction(current bool) actionStatus {
	if current {
		return actionStatus{Status: "not_recorded"}
	}
	return actionStatus{Status: "superseded"}
}

func actionReadError(err error) error {
	if errors.Is(err, idempotency.ErrConflict) || errors.Is(err, idempotency.ErrInProgress) {
		return ErrConflict
	}
	return err
}

func donationReceiptTx(ctx context.Context, tx *sql.Tx, actorKind string, actorID int64, mutation resources.ControlMutation, now int64, reset bool) (actionStatus, bool, error) {
	request, err := mutationIdentity(actorKind, actorID, idempotency.ScopeDonation, mutation, now)
	if err != nil {
		return actionStatus{}, false, err
	}
	var saved actionStatus
	var found bool
	if reset {
		var body []byte
		body, found, err = idempotency.DonationResponse(ctx, tx, request)
		if err == nil && found {
			// Return only the result of this reset, even if other fields or the
			// caller's access to the original service details have since changed.
			if json.Unmarshal(body, &saved) != nil || saved.FailureReset == nil {
				return actionStatus{}, false, ErrInvariant
			}
		}
	} else {
		found, err = idempotency.DonationApplied(ctx, tx, request)
	}
	if err != nil || !found {
		return actionStatus{}, false, actionReadError(err)
	}
	saved.Status = "applied"
	return saved, true, nil
}

func (s *Service) useStatus(ctx context.Context, role reviewerRole, actorID int64, action string, cmd *donationCommand[UsePatch]) (actionStatus, error) {
	tx, access, err := s.beginUseTx(ctx, role, actorID, cmd.donationID, true)
	if err != nil {
		return actionStatus{}, err
	}
	defer tx.Rollback()
	now, err := s.nowUnix()
	if err != nil {
		return actionStatus{}, err
	}
	target, err := access.mutationTarget(ctx, tx, cmd.donationID, cmd.useID, now)
	if err != nil {
		return actionStatus{}, err
	}
	if saved, found, err := donationReceiptTx(ctx, tx, access.actorKind(), access.actorID, cmd.mutation, now, action == "reset"); err != nil || found {
		return saved, err
	}
	return missingAction(target.active && target.revision == cmd.input.ExpectedRevision), nil
}

func (s *Service) appendStatus(ctx context.Context, userID int64, cmd *donationCommand[AppendUsesInput]) (actionStatus, error) {
	tx, err := s.beginBrowseTx(ctx, recurringOwner, userID)
	if err != nil {
		return actionStatus{}, err
	}
	defer tx.Rollback()
	now, err := s.nowUnix()
	if err != nil {
		return actionStatus{}, err
	}
	member, err := readAppendMemberTx(ctx, tx, userID, cmd.donationID, cmd.input.DonationKeyID, now)
	if err != nil {
		return actionStatus{}, err
	}
	if saved, found, err := donationReceiptTx(ctx, tx, "user", userID, cmd.mutation, now, false); err != nil || found {
		return saved, err
	}
	err = member.checkAppendTx(ctx, tx, userID, cmd.input)
	if errors.Is(err, ErrConflict) {
		return missingAction(false), nil
	}
	if err != nil {
		return actionStatus{}, err
	}
	return missingAction(true), nil
}

func (member appendMember) checkAppendTx(ctx context.Context, tx *sql.Tx, userID int64, input AppendUsesInput) error {
	services, err := input.services()
	if err != nil {
		return err
	}
	grant, wholeProtocol, err := member.grantTx(ctx, tx, userID, input, services)
	if err != nil {
		return err
	}
	if input.DiscoverySourceID != nil {
		if _, err := input.discoverySourceTx(ctx, tx, userID, grant.CredentialVersionID); err != nil {
			return err
		}
	}
	// Service changes have their own revision even if the donation did not change.
	rows, err := tx.QueryContext(ctx, `SELECT native_service_bit,revision,
 current_pending_revision_id IS NOT NULL OR current_approved_revision_id IS NOT NULL
 FROM donation_uses WHERE donation_key_id=? AND (native_service_bit & ?)<>0`, input.DonationKeyID, services.Mask())
	if err != nil {
		return err
	}
	defer rows.Close()
	revisions := make(map[int64]int64)
	for rows.Next() {
		var bit, revision int64
		var inUse bool
		if err := rows.Scan(&bit, &revision, &inUse); err != nil {
			return err
		}
		if inUse && !wholeProtocol {
			return ErrConflict
		}
		revisions[bit] = revision
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range input.Items {
		service, err := contract.ParseNativeServices([]contract.NativeService{item.NativeService})
		if err != nil {
			return ErrInvalidRequest
		}
		revision, exists := revisions[service.Mask()]
		if exists != (item.ExpectedRevision != nil) || exists && revision != *item.ExpectedRevision {
			return ErrConflict
		}
	}
	return nil
}

func (s *Service) pendingReviewStatus(ctx context.Context, role reviewerRole, actorID int64, cmd *donationCommand[PendingReviewInput]) (actionStatus, error) {
	tx, actual, actorID, err := s.beginReviewTx(ctx, role, actorID, true)
	if err != nil {
		return actionStatus{}, err
	}
	defer tx.Rollback()
	if actual != reviewerAdmin {
		if err = authz.RequireStewardPermission(ctx, tx, actorID, "donations.review"); err != nil {
			return actionStatus{}, err
		}
	}
	now, err := s.nowUnix()
	if err != nil {
		return actionStatus{}, err
	}
	if err = requireManagedDonationTx(ctx, tx, actual, cmd.donationID, now); err != nil {
		return actionStatus{}, err
	}
	request, err := mutationIdentity(string(actual), actorID, idempotency.ScopeControlMutation, cmd.mutation, now)
	if err != nil {
		return actionStatus{}, err
	}
	applied, err := idempotency.ControlApplied(ctx, tx, request)
	if err != nil {
		return actionStatus{}, actionReadError(err)
	}
	if applied {
		if err = requireReviewReceiptRangeTx(ctx, tx, actual, actorID, cmd.donationID, now); err != nil {
			return actionStatus{}, err
		}
		return actionStatus{Status: "applied"}, nil
	}
	if err = requireDonationRangeTx(ctx, tx, actual, actorID, cmd.donationID, now); err != nil {
		return actionStatus{}, err
	}
	var current bool
	err = tx.QueryRowContext(ctx, `SELECT status IN ('pending','approved') AND terminal_at IS NULL AND revision=? AND NOT EXISTS(
 SELECT 1 FROM donation_keys dk JOIN donation_key_memberships m ON m.donation_key_id=dk.id
 WHERE dk.donation_id=d.id AND dk.ended_at IS NULL AND dk.expires_at<=?) FROM donations d WHERE d.id=?`, cmd.input.ExpectedRevision, now, cmd.donationID).Scan(&current)
	if err != nil {
		return actionStatus{}, err
	}
	if current {
		if _, err = validatePendingReviewTx(ctx, tx, cmd.donationID, cmd.input); err != nil && !errors.Is(err, ErrConflict) {
			return actionStatus{}, err
		}
		current = err == nil
	}
	return missingAction(current), nil
}
