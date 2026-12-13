package creditfund

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/db"
)

// A transfer names the exact pool the administrator saw. In particular, an
// outdated Thursday form cannot send credits to the following week's pool.
type PoolRef struct {
	ID       string `json:"id"`
	Revision string `json:"revision"`
}

func (ref *PoolRef) valid() bool {
	if ref == nil || !db.ValidateOpaqueID(ref.ID, "pol_") {
		return false
	}
	revision, err := strconv.ParseInt(ref.Revision, 10, 64)
	return err == nil && revision > 0 && strconv.FormatInt(revision, 10) == ref.Revision
}

// Only one shared pool can participate, always opposite the platform.
func (c Change) selectedPool() (string, *PoolRef) {
	var kind string
	switch {
	case c.From == "platform":
		kind = c.To
	case c.To == "platform":
		kind = c.From
	}
	switch {
	case kind == activities.PoolTypeWelfare && c.Thursday == nil:
		return kind, c.Welfare
	case kind == activities.PoolTypeThursday && c.Welfare == nil:
		return kind, c.Thursday
	default:
		return "", nil
	}
}

func (st Status) pool(kind string) activities.FundingPool {
	switch kind {
	case activities.PoolTypeWelfare:
		return st.Welfare
	case activities.PoolTypeThursday:
		return st.Thursday
	default:
		return activities.FundingPool{}
	}
}

func (c Change) transferPoolAccount(ctx context.Context, tx *sql.Tx, before Status) (int64, error) {
	kind, ref := c.selectedPool()
	pool := before.pool(kind)
	if ref == nil || pool.ID != ref.ID || pool.Revision != ref.Revision || (kind == c.From && !pool.CanOut) || (kind == c.To && !pool.CanIn) {
		return 0, ErrConflict
	}
	// The current destination, opening window, balance and version were
	// read inside this write transaction, after final authorization.
	var id int64
	err := tx.QueryRowContext(ctx, `UPDATE shared_pools SET revision=revision+1
 WHERE id=? AND pool_type=? AND state='open' AND revision=? AND revision<9223372036854775807
 RETURNING account_id`, pool.ID, kind, pool.Revision).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrConflict
	}
	return id, err
}
