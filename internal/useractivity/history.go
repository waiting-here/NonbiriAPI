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

// An upgraded site can have daily counters before the first participation
// observation. Use the same explicit offset that created those counters.
func activityClockTx(ctx context.Context, tx *sql.Tx) (offset int64, started *int64, err error) {
	err = tx.QueryRowContext(ctx, `SELECT offset_minutes,started_at FROM audience_clock WHERE id=1`).Scan(&offset, &started)
	if errors.Is(err, sql.ErrNoRows) {
		configured, err := db.ResolveSiteTimezoneTx(ctx, tx)
		return int64(configured), nil, err
	}
	return offset, started, err
}

// DailyCutoffTx returns the first site midnight still visible in daily history.
func DailyCutoffTx(ctx context.Context, tx *sql.Tx, now int64) (int64, error) {
	offset, _, err := activityClockTx(ctx, tx)
	if err != nil {
		return 0, err
	}
	return firstKept(db.SiteDayKey(now, offset)), nil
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

func pendingExpiry(ctx context.Context, readers *sql.DB, now int64) ([]string, error) {
	tx, err := readers.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	cutoff, err := DailyCutoffTx(ctx, tx, now)
	if errors.Is(err, db.ErrTimezoneUnavailable) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var audience, users, site bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM audience_days WHERE day_key<?1),
 EXISTS(SELECT 1 FROM user_activity_daily WHERE day<?1),
 EXISTS(SELECT 1 FROM site_activity_daily WHERE day<?1)`, cutoff).Scan(&audience, &users, &site)
	if err != nil {
		return nil, err
	}
	var work []string
	if audience {
		work = append(work, `DELETE FROM audience_days WHERE (day_key,band,source) IN (
 SELECT day_key,band,source FROM audience_days WHERE day_key<? ORDER BY day_key,band,source LIMIT ?)`)
	}
	if users {
		work = append(work, `DELETE FROM user_activity_daily WHERE (day,user_id) IN (
 SELECT day,user_id FROM user_activity_daily WHERE day<? ORDER BY day,user_id LIMIT ?)`)
	}
	if site {
		work = append(work, `DELETE FROM site_activity_daily WHERE day IN (
 SELECT day FROM site_activity_daily WHERE day<? ORDER BY day LIMIT ?)`)
	}
	return work, nil
}

// Expire splits one bounded batch among all queues with expired days. Probe
// on the reader and recheck the site clock before deleting on the writer.
func Expire(ctx context.Context, readers, writer *sql.DB, now int64) (int64, error) {
	if readers == nil || writer == nil || !validTime(now) {
		return 0, ErrInvalid
	}
	work, err := pendingExpiry(ctx, readers, now)
	if err != nil || len(work) == 0 {
		return 0, err
	}
	tx, err := writer.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	offset, started, err := activityClockTx(ctx, tx)
	if errors.Is(err, db.ErrTimezoneUnavailable) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	cutoff := firstKept(db.SiteDayKey(now, offset))
	var total int64
	for _, query := range work {
		result, err := tx.ExecContext(ctx, query, cutoff, 1024/len(work))
		if err != nil {
			return 0, err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return 0, err
		}
		total += n
	}
	// Removing the last old day must not make the site's time zone editable.
	if total > 0 && started == nil {
		if err = db.FreezeSiteTimezoneTx(ctx, tx, now); err != nil {
			return 0, err
		}
	}
	return total, tx.Commit()
}
