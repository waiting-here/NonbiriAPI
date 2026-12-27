package riskaudit

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/riskaudit/minutestore"
)

// Only these four constants are SQL identifiers. Each observation has its
// own clock. Equal timestamps are corrections, including across flushes.
var minuteQueries = map[string]minuteSQL{
	"total":        minuteStatements("total"),
	"self":         minuteStatements("self"),
	"charity":      minuteStatements("charity"),
	"unclassified": minuteStatements("unclassified"),
}

type minuteSQL struct {
	fields, present, update, upsert string
}

func minuteStatements(column string) minuteSQL {
	q := minuteSQL{fields: "total,total_updated_at,NULL,NULL", present: "total IS NOT NULL"}
	if column != "total" {
		q.fields = "total,total_updated_at," + column + "," + column + "_updated_at"
		q.present = "(total IS NOT NULL OR " + column + " IS NOT NULL)"
	}
	set := column + "=?4," + column + "_updated_at=?5"
	current := column + "_updated_at IS NULL OR ?5>=" + column + "_updated_at"
	q.update = `UPDATE risk_audit_minutes SET ` + set + `
WHERE user_id=?1 AND minute=?2 AND epoch=?3
 AND (` + current + `) AND EXISTS(SELECT 1 FROM users WHERE id=?1)`
	q.upsert = fmt.Sprintf(`INSERT INTO risk_audit_minutes(user_id,minute,epoch,%[1]s,%[1]s_updated_at)
SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM users WHERE id=?1)
ON CONFLICT(user_id,minute,epoch) DO UPDATE SET `, column) + set + " WHERE " + current
	return q
}

type minuteWrite uint8

const (
	minuteSkipped minuteWrite = iota
	minuteUpdated
	minuteUpserted
)

// Most one-second flushes revisit an existing minute. Try a direct update
// to avoid the insert-only capacity trigger. After a skipped observation
// (e.g. a full table), use one statement per remaining item in this batch.
func (q minuteSQL) save(ctx context.Context, tx *sql.Tx, m Minute, packed []byte, tryUpdate bool) (minuteWrite, error) {
	exec := func(statement string) (bool, error) {
		result, err := tx.ExecContext(ctx, statement, m.UserID, m.Minute, m.Epoch, packed, m.UpdatedAt)
		if err != nil {
			return false, ErrUnavailable
		}
		n, err := result.RowsAffected()
		if err != nil {
			return false, ErrUnavailable
		}
		return n != 0, nil
	}
	if tryUpdate {
		if updated, err := exec(q.update); err != nil {
			return minuteSkipped, err
		} else if updated {
			return minuteUpdated, nil
		}
	}
	if saved, err := exec(q.upsert); !saved || err != nil {
		return minuteSkipped, err
	}
	return minuteUpserted, nil
}

func (m Minute) values() minutestore.Values {
	return minutestore.Values{
		RPMCommitted: m.RPMCommitted, RPMReleased: m.RPMReleased, RPMPending: m.RPMPending,
		RPMDenied: m.RPMDenied, ConcurrencyDenied: m.ConcurrencyDenied, OccupancyMillis: m.OccupancyMillis,
		Peak: int64(m.Peak), RPMLimit: int64(m.RPMLimit), ConcurrencyLimit: int64(m.ConcurrencyLimit),
		Coverage: int64(m.Coverage), ConfigRevision: m.ConfigRevision, SaturationMicrosMillis: m.SaturationMicrosMillis,
	}
}

func readMinutes(ctx context.Context, tx *sql.Tx, users []int64, w Window) ([]Minute, bool, error) {
	return readMinutePage(ctx, tx, users, w, maxReadMinutes)
}

// The limit and the public ordering apply to observations, not database
// rows. A minute may contain only a category, with no total to synthesize.
func readMinutePage(ctx context.Context, tx *sql.Tx, users []int64, w Window, limit int) ([]Minute, bool, error) {
	if len(users) == 0 {
		return []Minute{}, false, nil
	}
	if len(users) > MaxPage {
		return nil, false, ErrInvalid
	}
	kind := w.Kind
	if kind == "" {
		kind = "total"
	}
	q, ok := minuteQueries[kind]
	if !ok {
		return nil, false, ErrInvalid
	}
	args := make([]any, 0, len(users)+3)
	for _, user := range users {
		args = append(args, user)
	}
	args = append(args, w.From, w.To, limit+1)
	rows, err := tx.QueryContext(ctx, `SELECT user_id,minute,epoch,`+q.fields+` FROM risk_audit_minutes
 WHERE user_id IN (?`+strings.Repeat(",?", len(users)-1)+`) AND minute>=? AND minute<? AND `+q.present+`
 ORDER BY user_id,minute,epoch LIMIT ?`, args...)
	if err != nil {
		return nil, false, ErrUnavailable
	}
	defer rows.Close()
	// The former binary call_kind order places charity and self before
	// total, with unclassified after it. A page can end between them.
	order := [2]int{0, 1}
	if kind < "total" {
		order = [2]int{1, 0}
	}
	kinds := [2]string{"total", kind}
	var raw [2][]byte
	var at [2]sql.NullInt64
	var m Minute
	out := make([]Minute, 0)
	for rows.Next() {
		if rows.Scan(&m.UserID, &m.Minute, &m.Epoch, &raw[0], &at[0], &raw[1], &at[1]) != nil {
			return nil, false, ErrUnavailable
		}
		for _, i := range order {
			if !at[i].Valid {
				continue
			}
			if len(out) == limit {
				return out, true, nil
			}
			v, err := minutestore.Decode(raw[i])
			if err != nil || v.Peak > math.MaxInt || v.RPMLimit > math.MaxInt || v.ConcurrencyLimit > math.MaxInt || v.Coverage > math.MaxInt {
				return nil, false, ErrUnavailable
			}
			m.Kind, m.UpdatedAt = kinds[i], at[i].Int64
			m.RPMCommitted, m.RPMReleased, m.RPMPending = v.RPMCommitted, v.RPMReleased, v.RPMPending
			m.RPMDenied, m.ConcurrencyDenied, m.OccupancyMillis = v.RPMDenied, v.ConcurrencyDenied, v.OccupancyMillis
			m.Peak, m.RPMLimit, m.ConcurrencyLimit = int(v.Peak), int(v.RPMLimit), int(v.ConcurrencyLimit)
			m.Coverage, m.ConfigRevision, m.SaturationMicrosMillis = int(v.Coverage), v.ConfigRevision, v.SaturationMicrosMillis
			out = append(out, m)
		}
	}
	if rows.Err() != nil {
		return nil, false, ErrUnavailable
	}
	return out, false, nil
}
