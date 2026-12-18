package donation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/charityscope"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/queryread"
)

func (s *Service) beginBrowseTx(ctx context.Context, role reviewerRole, userID int64) (*sql.Tx, error) {
	tx, _, err := s.beginBrowseActorTx(ctx, role, userID)
	return tx, err
}

func (s *Service) beginBrowseActorTx(ctx context.Context, role reviewerRole, userID int64) (*sql.Tx, int64, error) {
	if s == nil {
		return nil, 0, ErrUnavailable
	}
	return s.beginBrowseActorTxOn(ctx, s.readDB, role, userID)
}

func (s *Service) beginBrowseActorTxOn(ctx context.Context, database *sql.DB, role reviewerRole, userID int64) (*sql.Tx, int64, error) {
	if s == nil || database == nil || ctx == nil {
		return nil, 0, ErrUnavailable
	}
	tx, err := database.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	switch role {
	case recurringOwner:
		if nilDependency(s.ownerAuth) || userID <= 0 {
			err = ErrUnauthorized
		} else {
			err = mapAuthorization(s.ownerAuth.AuthorizeUserMutation(ctx, tx, userID))
		}
	case reviewerAdmin:
		if nilDependency(s.roleAuth) {
			err = ErrUnavailable
		} else {
			err = tx.QueryRowContext(ctx, `SELECT id FROM users WHERE is_admin=1`).Scan(&userID)
			if errors.Is(err, sql.ErrNoRows) {
				err = ErrForbidden
			}
			if err == nil {
				err = mapAuthorization(s.roleAuth.AuthorizeAdminMutation(ctx, tx, userID))
			}
		}
	case reviewerSteward, reviewerGranted:
		if nilDependency(s.roleAuth) || userID <= 0 {
			err = ErrForbidden
		} else {
			err = mapAuthorization(s.roleAuth.AuthorizeStewardMutation(ctx, tx, userID))
		}
	default:
		err = ErrInvalidRequest
	}
	if err != nil {
		_ = tx.Rollback()
		return nil, 0, err
	}
	return tx, userID, nil
}

func browseIDs(ctx context.Context, tx *sql.Tx, query string, args []any, page pagination.Request) ([]int64, pagination.Metadata, error) {
	return browseOrderedIDs(ctx, tx, query, args, page, "")
}

func browseOrderedIDs(ctx context.Context, tx *sql.Tx, query string, args []any, page pagination.Request, sort string) ([]int64, pagination.Metadata, error) {
	metadata, offset, err := queryread.Window(ctx, tx, query, args, page)
	if errors.Is(err, pagination.ErrInvalid) {
		return nil, metadata, ErrInvalidRequest
	}
	if err != nil {
		return nil, metadata, fmt.Errorf("donation: count browse rows: %w", err)
	}
	selection := db.MaterializePage(query+` ORDER BY 1 LIMIT ? OFFSET ?`, `ORDER BY id`)
	if sort != "" {
		order := " ORDER BY created_at ASC, id ASC"
		if sort == "newest" {
			order = " ORDER BY created_at DESC, id DESC"
		}
		selection = "SELECT id FROM (" + query + ")" + order + " LIMIT ? OFFSET ?"
	}
	rows, err := tx.QueryContext(ctx, selection, append(args, page.Size, offset)...)
	if err != nil {
		return nil, metadata, fmt.Errorf("donation: read browse rows: %w", err)
	}
	ids, err := scanIDs(rows)
	return ids, metadata, err
}

// Logical expiration affects browse state immediately. Its cleanup event has
// no recorded timestamp yet, so it must not invent one or advance a revision.
// The eventual mutation/worker records the actual event using the normal path.
func logicalHeaderTx(ctx context.Context, tx *sql.Tx, donationID, now int64) (AdminDonation, error) {
	out, err := getDonationHeaderTx(ctx, tx, donationID, now)
	if err != nil {
		return out, err
	}
	if out.Status == "pending" || out.Status == "approved" {
		var active bool
		err = tx.QueryRowContext(ctx, `SELECT `+logicallyActiveDonationSQL+` FROM donations d WHERE d.id=?`, now, donationID).Scan(&active)
		if err != nil {
			return out, err
		}
		if !active {
			out.Status = "expired"
		}
	}
	out.Handling = effectiveHandling(out.Handling, out.Status)
	return out, nil
}

func recurringSummaryTx(ctx context.Context, tx *sql.Tx, keyID, now int64) (RecurringSummary, error) {
	rules, err := donationquota.Views(ctx, tx, keyID, now)
	if err != nil {
		return RecurringSummary{}, quotaError(err)
	}
	count := strconv.Itoa(len(rules))
	sort.SliceStable(rules, func(i, j int) bool { return rules[i].State == "limited" && rules[j].State != "limited" })
	if len(rules) > 3 {
		rules = rules[:3]
	}
	return RecurringSummary{RuleCount: count, Rules: rules}, nil
}

func managedKeySummary(key AdminDonationKey, header AdminDonation, rules RecurringSummary) ManagedKeySummary {
	var approval *string
	if header.ReviewResult != nil && header.ReviewResult.Decision == "approve" {
		note := header.ReviewResult.Reason
		approval = &note
	}
	return ManagedKeySummary{SafeSource: key.SafeSource, CanManage: key.CanManage, DonationNote: header.Description, ApprovalNote: approval, VisibleModels: []charityscope.VisibleModel{}, DonationKey: ownerKey(key), RecurringReceipt: RecurringReceipt{
		DonationID: header.ID, KeyID: key.ID, DonationRevision: header.Revision}, RecurringSummary: rules,
		AuthorizedExpiresAt: key.AuthorizedExpiresAt, SafeNote: key.SafeNote,
		MaxConcurrency: key.MaxConcurrency, MaxRPM: key.MaxRPM,
		ConcurrencyOverflow: key.ConcurrencyOverflow, RPMOverflow: key.RPMOverflow, ConcurrencyQueueLimit: key.ConcurrencyQueueLimit, RPMQueueLimit: key.RPMQueueLimit, KeyLimitsRevision: key.KeyLimitsRevision, BindingCount: key.BindingCount, Idle: key.Idle, Handling: header.Handling}
}

func (s *Service) keysPage(ctx context.Context, role reviewerRole, userID, donationID int64, page pagination.Request, views ...string) (Page[ManagedKeySummary], error) {
	var empty Page[ManagedKeySummary]
	view := ""
	if len(views) > 0 {
		view = views[0]
	}
	if view != "" && view != "all" && view != "current" && view != "ended" {
		return empty, ErrInvalidRequest
	}
	if role != recurringOwner && view != "" {
		return empty, ErrInvalidRequest
	}
	if ctx == nil || donationID <= 0 || !page.Valid() {
		return empty, ErrInvalidRequest
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var tx *sql.Tx
	var scope charityscope.Scope
	var err error
	if role == recurringOwner {
		tx, err = s.beginBrowseTx(ctx, role, userID)
	} else {
		tx, scope, err = s.beginScopedTx(ctx, role, userID, false)
	}
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	now, err := s.nowUnix()
	if err != nil {
		return empty, err
	}
	if role != recurringOwner {
		if err := scope.RequireDonation(ctx, tx, donationID, now); err != nil {
			return empty, scopeError(err)
		}
	}
	if role == recurringOwner {
		var owned bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM donations WHERE id=? AND user_id=?)`, donationID, userID).Scan(&owned); err != nil {
			return empty, err
		}
		if !owned {
			return empty, ErrNotFound
		}
	}
	visible, err := donationOrdinarilyVisibleTx(ctx, tx, donationID, now)
	if err != nil {
		return empty, err
	}
	if !visible && (role == reviewerAdmin || role == reviewerSteward || role == reviewerGranted) {
		visible, err = s.managementHeldRead(ctx, tx, role, userID, donationID, now)
		if err != nil {
			return empty, err
		}
	}
	if !visible {
		return empty, ErrNotFound
	}
	header, err := logicalHeaderTx(ctx, tx, donationID, now)
	if err != nil {
		return empty, err
	}
	query, args := `SELECT dk.id FROM donation_keys dk JOIN donations d ON d.id=dk.donation_id WHERE dk.donation_id=?`, []any{donationID}
	var refreshAt int64
	if view == "current" || view == "ended" {
		// A key outside the requested page can enter the ended view or
		// shift the current page. Include it even when this page is empty.
		if header.Status == "pending" || header.Status == "approved" {
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MIN(CASE WHEN expires_at>? THEN expires_at END),0)
FROM donation_keys WHERE donation_id=? AND ended_at IS NULL`, now, donationID).Scan(&refreshAt); err != nil {
				return empty, fmt.Errorf("donation: read next key view change: %w", err)
			}
		}
		active := `(d.status IN ('pending','approved') AND dk.ended_at IS NULL AND (dk.expires_at IS NULL OR dk.expires_at>?))`
		if view == "current" {
			query += ` AND ` + active
		} else {
			query += ` AND NOT ` + active
		}
		args = append(args, now)
	}
	if scope.RestrictedKeys() {
		predicate, values := scope.KeyPredicate(now, false)
		query += " AND " + predicate
		args = append(args, values...)
	}
	ids, metadata, err := browseIDs(ctx, tx, query, args, page)
	if err != nil {
		return empty, err
	}
	keys, err := readDonationKeySelectionWithStatusesTx(ctx, tx, donationID, header.Status, now, ids)
	if err != nil {
		return empty, err
	}
	canManage, err := keyManagementAllowedTx(ctx, tx, role, userID)
	if err != nil {
		return empty, err
	}
	result := Page[ManagedKeySummary]{Data: make([]ManagedKeySummary, 0, len(keys)), Pagination: &metadata, RefreshAt: refreshAt}
	for _, key := range keys {
		id, err := strconv.ParseInt(key.ID, 10, 64)
		if err != nil {
			return empty, ErrInvariant
		}
		rules, err := recurringSummaryTx(ctx, tx, id, now)
		if err != nil {
			return empty, err
		}
		value := managedKeySummary(key, header, rules)
		value.CanManage = value.CanManage && canManage
		if role == recurringOwner {
			value.EndpointID = key.OwnerEndpointID
			value.CanManage = false
		}
		if scope.Redact {
			value.EndpointKeyID = nil
		}
		if role != recurringOwner {
			impact, err := scope.Impact(ctx, tx, id)
			if err != nil {
				return empty, err
			}
			value.VisibleModels, value.VisibleModelsTruncated = impact.VisibleModels, impact.VisibleModelsTruncated
		}
		result.Data = append(result.Data, value)
	}
	if err := tx.Commit(); err != nil {
		return empty, err
	}
	return result, nil
}

func (s *Service) KeysOwnerPage(ctx context.Context, userID, donationID int64, page pagination.Request, views ...string) (Page[OwnerKeySummary], error) {
	result, err := s.keysPage(ctx, recurringOwner, userID, donationID, page, views...)
	if err != nil {
		return Page[OwnerKeySummary]{}, err
	}
	out := Page[OwnerKeySummary]{Data: make([]OwnerKeySummary, 0, len(result.Data)), Pagination: result.Pagination, RefreshAt: result.RefreshAt}
	for _, key := range result.Data {
		row := OwnerKeySummary{DonationKey: key.DonationKey, RecurringReceipt: key.RecurringReceipt, RecurringSummary: key.RecurringSummary}
		// EndpointID is only present when the endpoint still belongs to the
		// donor. A missing key must not look like a key with unlimited rates.
		if key.EndpointID != nil && key.EndpointKeyID != nil &&
			key.MaxConcurrency != nil && key.MaxRPM != nil &&
			key.ConcurrencyOverflow != nil && key.RPMOverflow != nil &&
			key.ConcurrencyQueueLimit != nil && key.RPMQueueLimit != nil {
			row.ServiceLimits = &OwnerServiceLimits{
				MaxConcurrency: *key.MaxConcurrency, MaxRPM: *key.MaxRPM,
				ConcurrencyOverflow: *key.ConcurrencyOverflow, RPMOverflow: *key.RPMOverflow,
				ConcurrencyQueueLimit: *key.ConcurrencyQueueLimit, RPMQueueLimit: *key.RPMQueueLimit,
			}
		}
		out.Data = append(out.Data, row)
	}
	return out, nil
}

func (s *Service) KeysAdminPage(ctx context.Context, donationID int64, page pagination.Request) (Page[ManagedKeySummary], error) {
	return s.keysPage(ctx, reviewerAdmin, 0, donationID, page)
}

func (s *Service) KeysStewardPage(ctx context.Context, userID, donationID int64, page pagination.Request) (Page[ManagedKeySummary], error) {
	return s.keysPage(ctx, reviewerSteward, userID, donationID, page)
}
