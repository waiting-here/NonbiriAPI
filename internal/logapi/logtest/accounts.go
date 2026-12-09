// Package logtest provides account fixtures for repository and cross-package tests.
package logtest

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

// Accounts binds admin reads to the fixture's signed-in administrator. Both
// roles check the live account in the transaction that will read the logs.
type Accounts struct {
	AdminID int64
	Now     func() time.Time
}

func (a Accounts) AuthorizeLogRead(ctx context.Context, tx *sql.Tx, role string, id int64) error {
	switch role {
	case "admin":
		id = a.AdminID
	case "user":
	default:
		return authz.ErrForbidden
	}
	now := a.Now
	if now == nil {
		now = time.Now
	}
	var one int
	err := tx.QueryRowContext(ctx, `SELECT 1 FROM users WHERE id=? AND is_admin=? AND (is_banned=0 OR banned_until<=?)`, id, role == "admin", now().Unix()).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return authz.ErrForbidden
	}
	return err
}

// Admin creates the administrator who reads persisted facts in a real store.
func Admin(t testing.TB, database *sql.DB) Accounts {
	t.Helper()
	result, err := database.Exec(`INSERT INTO users(username,is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
VALUES('log reader',1,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	if err != nil {
		t.Fatal(err)
	}
	id, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	return Accounts{AdminID: id}
}
