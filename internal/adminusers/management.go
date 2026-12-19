package adminusers

import (
	"context"
	"database/sql"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

type managementRole uint8

const (
	roleAdmin managementRole = iota
	roleSteward
)

func (role managementRole) actorKind() string {
	if role == roleSteward {
		return "steward"
	}
	return "admin"
}

func (role managementRole) route(adminRoute string) string {
	if role == roleSteward {
		return "/api/steward" + strings.TrimPrefix(adminRoute, "/admin/api")
	}
	return adminRoute
}

func (s *Service) beginManagement(ctx context.Context, actorID int64, role managementRole, readOnly bool) (*sql.Tx, error) {
	tx, _, err := s.beginManagementAccess(ctx, actorID, role, readOnly, false)
	return tx, err
}

func (s *Service) beginManagedUserRead(ctx context.Context, actorID int64, role managementRole, readOnly bool) (*sql.Tx, error) {
	tx, _, err := s.beginManagementAccess(ctx, actorID, role, readOnly, true)
	return tx, err
}

func (s *Service) beginManagementAccess(ctx context.Context, actorID int64, role managementRole, readOnly, allowTrainee bool) (*sql.Tx, bool, error) {
	if s == nil || s.database == nil || ctx == nil || actorID <= 0 {
		return nil, false, ErrUnauthorized
	}
	database := s.database
	if readOnly {
		database = s.readDB
	}
	tx, err := database.BeginTx(ctx, &sql.TxOptions{ReadOnly: readOnly})
	if err != nil {
		return nil, false, classifyDatabaseError("begin management transaction", err)
	}
	trainee, err := s.authorizeManagementTx(ctx, tx, actorID, role, allowTrainee)
	if err != nil {
		tx.Rollback()
		return nil, false, err
	}
	return tx, trainee, nil
}

// The preflight is deliberately outside the write transaction. Identity
// resolution may use another SQL connection, and the target is rechecked
// inside the subsequent write transaction after the identity gate is held.
func (s *Service) lockUserIdentity(ctx context.Context, actorID, userID int64, role managementRole, allowTrainee bool) (string, func(), error) {
	if s == nil || userID <= 0 || ctx == nil {
		return "", nil, ErrNotFound
	}
	tx, trainee, err := s.beginManagementAccess(ctx, actorID, role, true, allowTrainee)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	row, err := readUserRow(ctx, tx, userID)
	if err != nil {
		return "", nil, err
	}
	if role == roleSteward && !canManageUser(row, actorID, trainee) {
		return "", nil, ErrForbidden
	}
	if !row.discordID.Valid || row.discordID.String == "" {
		return "", nil, ErrConflict
	}
	if err := tx.Commit(); err != nil {
		return "", nil, classifyDatabaseError("commit identity authorization", err)
	}
	release, err := s.lockIdentity(ctx, row.discordID.String)
	if err != nil {
		return "", nil, err
	}
	return row.discordID.String, release, nil
}

// The target check precedes replay for stewards. A cached response cannot
// authorize editing oneself or an account that has since become a steward.
func (s *Service) beginUserMutation(ctx context.Context, actorID, userID int64, role managementRole, control ControlMutation, now int64, allowTraineeBan bool) (*sql.Tx, userRow, idempotency.Decision, error) {
	return s.beginUserMutationAccess(ctx, actorID, userID, role, control, now, allowTraineeBan, false)
}

func (s *Service) beginUserMutationAccess(ctx context.Context, actorID, userID int64, role managementRole, control ControlMutation, now int64, allowTraineeBan, limitsOnly bool) (*sql.Tx, userRow, idempotency.Decision, error) {
	tx, trainee, err := s.beginManagementAccess(ctx, actorID, role, false, allowTraineeBan || limitsOnly)
	if err != nil {
		return nil, userRow{}, idempotency.Decision{}, err
	}
	var row userRow
	if role == roleSteward {
		row, err = readUserRow(ctx, tx, userID)
		if err == nil && !canManageUser(row, actorID, trainee) {
			err = ErrForbidden
		}
	}
	var decision idempotency.Decision
	if err == nil {
		decision, err = beginControlMutation(ctx, tx, actorID, role, control, now)
	}
	// Changing an existing ban could shorten it, effectively granting an unban.
	// An identical replay remains valid after the target-level check above.
	if err == nil && decision.Kind != idempotency.Replay {
		err = authorizeExistingBanChange(ctx, tx, actorID, row, trainee, limitsOnly, now)
	}
	if err == nil && role == roleAdmin && decision.Kind != idempotency.Replay {
		row, err = readUserRow(ctx, tx, userID)
	}
	if err != nil {
		tx.Rollback()
		return nil, userRow{}, idempotency.Decision{}, err
	}
	return tx, row, decision, nil
}

func canManageUser(row userRow, actorID int64, trainee bool) bool {
	limit := int64(6)
	if trainee {
		limit = 5
	}
	return row.id != actorID && (!row.manualLevel.Valid || row.manualLevel.Int64 < limit)
}

func usersCursorOwner(query UserListQuery, role managementRole, actorID int64) string {
	filter := "any"
	if query.IsBanned != nil {
		filter = strconv.FormatBool(*query.IsBanned)
	}
	parts := []string{"users", role.actorKind(), strconv.FormatInt(actorID, 10), filter, query.Q, strconv.Itoa(query.Level), strconv.FormatInt(query.UserID, 10)}
	if query.DiscordID != "" {
		parts = append(parts, query.DiscordID)
	}
	return filterOwner(parts...)
}

func (s *Service) authorizeManagementTx(ctx context.Context, tx *sql.Tx, actorID int64, role managementRole, allowTrainee bool) (bool, error) {
	var err error
	trainee := false
	switch role {
	case roleAdmin:
		err = s.finalAuth.AuthorizeAdmin(ctx, tx, actorID)
	case roleSteward:
		trainee, err = s.finalAuth.AuthorizeUserManagement(ctx, tx, actorID)
		if err == nil {
			permission := authz.StewardPermissionFromContext(ctx)
			if permission == "" {
				if allowTrainee {
					permission = "users.read"
				} else {
					permission = "delegate"
				}
			}
			err = authz.RequireStewardPermission(ctx, tx, actorID, permission)
		}
	default:
		err = ErrForbidden
	}
	if err != nil {
		return false, classifyAuthorizationError(err)
	}
	return trainee, nil
}

// authorizeExistingBanChange preserves the corrective-management prerequisite
// for replacing an active ban or changing a banned account beyond its limits.
func authorizeExistingBanChange(ctx context.Context, tx *sql.Tx, actorID int64, row userRow, trainee, limitsOnly bool, now int64) error {
	if trainee && !limitsOnly && row.isBanned == 1 && (!row.bannedUntil.Valid || row.bannedUntil.Int64 > now) {
		return authz.RequireStewardPermission(ctx, tx, actorID, "users.unban")
	}
	return nil
}
