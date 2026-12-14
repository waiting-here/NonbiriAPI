package riskaudit

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/riskaudit/minutestore"
)

// Only these four constants are SQL identifiers. Each upsert touches one
// category and its clock, even when the collector split a minute across
// flushes. Equal timestamps are corrections, just as for the old rows.
var minuteQueries = map[string]minuteSQL{
	"total":        minuteStatements("total"),
	"self":         minuteStatements("self"),
	"charity":      minuteStatements("charity"),
	"unclassified": minuteStatements("unclassified"),
}

type minuteSQL struct {
	fields, present, upsert string
}

func minuteStatements(column string) minuteSQL {
	q := minuteSQL{fields: "total,total_updated_at,NULL,NULL", present: "total IS NOT NULL"}
	if column != "total" {
		q.fields = "total,total_updated_at," + column + "," + column + "_updated_at"
		q.present = "(total IS NOT NULL OR " + column + " IS NOT NULL)"
	}
	q.upsert = fmt.Sprintf(`INSERT INTO risk_audit_minutes(user_id,minute,epoch,%[1]s,%[1]s_updated_at)
SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM users WHERE id=?1)
ON CONFLICT(user_id,minute,epoch) DO UPDATE SET
 %[1]s=excluded.%[1]s,%[1]s_updated_at=excluded.%[1]s_updated_at
WHERE %[1]s_updated_at IS NULL OR excluded.%[1]s_updated_at>=%[1]s_updated_at`, column)
	return q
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
