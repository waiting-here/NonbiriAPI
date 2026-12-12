package useractivity

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

type ParticipationDay struct {
	Date    string   `json:"date"`
	Sources []string `json:"sources"`
}

func localDate(start, minutes int64) string {
	return time.Unix(start+minutes*60, 0).UTC().Format(time.DateOnly)
}

func firstKept(today int64) int64 {
	return today - (DaysKept-1)*SecondsPerDay
}

// ParticipationTx reads only the requesting account's flags. The recursive
// calendar makes this a bounded set of exact (day, band) lookups without a
// separate history index. Neither the packing slot nor other flags are exported.
func ParticipationTx(ctx context.Context, tx *sql.Tx, userID, now int64) ([]ParticipationDay, error) {
	if tx == nil || userID < 1 || !validTime(now) {
		return nil, ErrInvalid
	}
	out := make([]ParticipationDay, 0)
	var slot, minutes int64
	err := tx.QueryRowContext(ctx, `SELECT m.slot,c.offset_minutes FROM audience_members m JOIN audience_clock c ON c.id=1 WHERE m.user_id=?`, userID).Scan(&slot, &minutes)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	band, bit := splitSlot(slot)
	today := db.SiteDayKey(now, minutes)
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE calendar(d) AS (
   VALUES(?) UNION ALL SELECT d+86400 FROM calendar WHERE d<?
 ) SELECT d,source FROM calendar CROSS JOIN audience_days
 WHERE day_key=d AND band=? AND (members & ?)<>0 ORDER BY d,source`, firstKept(today), today, band, bit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var last int64
	for rows.Next() {
		var day int64
		var source Source
		if err = rows.Scan(&day, &source); err != nil {
			return nil, err
		}
		if !source.Valid() {
			return nil, errors.New("useractivity: unknown stored category")
		}
		if len(out) == 0 || day != last {
			out = append(out, ParticipationDay{Date: localDate(day, minutes)})
			last = day
		}
		entry := &out[len(out)-1]
		entry.Sources = append(entry.Sources, catalog[source].Key)
	}
	return out, rows.Err()
}

// Expire deletes in small batches using the primary key. Only take a writer
// when there is work. Reads apply the same cutoff even during catch-up.
func Expire(ctx context.Context, readers, writer *sql.DB, now int64) (int64, error) {
	if readers == nil || writer == nil || !validTime(now) {
		return 0, ErrInvalid
	}
	var first, minutes int64
	err := readers.QueryRowContext(ctx, `SELECT day_key,offset_minutes FROM audience_days CROSS JOIN audience_clock WHERE id=1 ORDER BY day_key LIMIT 1`).Scan(&first, &minutes)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	cutoff := firstKept(db.SiteDayKey(now, minutes))
	if first >= cutoff {
		return 0, nil
	}
	result, err := writer.ExecContext(ctx, `DELETE FROM audience_days WHERE (day_key,band,source) IN (
  SELECT day_key,band,source FROM audience_days WHERE day_key<? ORDER BY day_key,band,source LIMIT 1024
 )`, cutoff)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
