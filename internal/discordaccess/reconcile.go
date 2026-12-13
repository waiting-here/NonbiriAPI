package discordaccess

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"time"
)

// ReconcileRules runs in the configuration transaction. Exports, status counts
// and background operations must all see the same decision as the new rule,
// even for accounts that will never sign in again.
func ReconcileRules(ctx context.Context, tx *sql.Tx, previous, current string, now time.Time) error {
	next, err := parse(current, 0)
	if err != nil {
		return err
	}
	if !next.active {
		_, err = tx.ExecContext(ctx, "DELETE FROM discord_access_checks")
		return err
	}
	old, err := parse(previous, 0)
	if err != nil || old.SameChecks(next.Policy) {
		return err
	}
	write, err := tx.PrepareContext(ctx, `UPDATE discord_access_checks
 SET status=?, checked_at=?, next_check=?, facts=? WHERE user_id=?`)
	if err != nil {
		return err
	}
	defer write.Close()

	// Close each read cursor before updating the same table. The primary key
	// never changes, so paging also bounds memory for sites with many members.
	var after int64
	for {
		page, err := readChecks(ctx, tx, after)
		if err != nil || len(page) == 0 {
			return err
		}
		for _, row := range page {
			var saved observations
			if err = json.Unmarshal([]byte(row.facts), &saved); err != nil {
				return err
			}
			kept := next.retain(old, saved)
			status, due, checked := next.evaluate(kept, now, 0)
			if row.next == 0 {
				// A missed event or an exemption change still needs a fresh check.
				due = 0
			}
			raw, err := json.Marshal(kept)
			if err != nil {
				return err
			}
			if status == row.status && checked == row.checked && due == row.next && string(raw) == row.facts {
				continue
			}
			if _, err = write.ExecContext(ctx, status, checked, due, string(raw), row.id); err != nil {
				return err
			}
		}
		after = page[len(page)-1].id
	}
}

type savedCheck struct {
	id, checked, next int64
	status, facts     string
}

func readChecks(ctx context.Context, tx *sql.Tx, after int64) ([]savedCheck, error) {
	rows, err := tx.QueryContext(ctx, `SELECT user_id, checked_at, next_check, status, facts
 FROM discord_access_checks WHERE user_id>? ORDER BY user_id LIMIT 128`, after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var page []savedCheck
	for rows.Next() {
		var row savedCheck
		if err = rows.Scan(&row.id, &row.checked, &row.next, &row.status, &row.facts); err != nil {
			return nil, err
		}
		page = append(page, row)
	}
	return page, rows.Err()
}

func (p *settings) retain(old *settings, saved observations) observations {
	kept := make(observations, len(saved))
	for _, g := range p.servers {
		v, ok := saved[g.ID]
		if !ok || v.Scope != old.scope[g.ID] {
			continue
		}
		// A timed bot check must not become an indefinite sign-in proof.
		if g.Mode == "login" && !v.Login {
			continue
		}
		if v.Scope != p.scope[g.ID] {
			v.Scope = p.scope[g.ID]
			roles := p.roles[g.ID]
			v.Roles = slices.DeleteFunc(v.Roles, func(id string) bool { return !slices.Contains(roles, id) })
			// Only matching roles were saved. A newly referenced role is
			// unknown for a member, even under a negated condition.
			var unknown []string
			if v.Present {
				for _, id := range roles {
					if !slices.Contains(old.roles[g.ID], id) || slices.Contains(v.UnknownRoles, id) {
						unknown = append(unknown, id)
					}
				}
			}
			v.UnknownRoles = unknown
			if len(unknown) > 0 && g.Mode != "login" {
				v.Retry = true
			}
		}
		kept[g.ID] = v
	}
	return kept
}
