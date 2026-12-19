package fatfish

import (
	"context"
	"database/sql"
)

// EntryWindow describes scheduling only. Existing challenges have independent
// deadlines and all permissions and prices are checked again on write.
type EntryWindow struct {
	State       string `json:"state"`
	StartsAt    *int64 `json:"starts_at,omitempty"`
	EndsAt      *int64 `json:"ends_at,omitempty"`
	ServerNowMS int64  `json:"server_now_ms"`
}

type activitySchedule struct {
	start, end sql.NullInt64
	paused     int
}

func readScheduleTx(ctx context.Context, tx *sql.Tx) (activitySchedule, error) {
	var schedule activitySchedule
	err := tx.QueryRowContext(ctx, `SELECT starts_at,ends_at,paused FROM limited_activity_configs WHERE activity_key='fat-fish'`).Scan(&schedule.start, &schedule.end, &schedule.paused)
	return schedule, err
}

func (s activitySchedule) open(nowMS int64) bool {
	return s.paused == 0 && s.start.Valid && s.end.Valid && nowMS >= s.start.Int64*1000 && nowMS < s.end.Int64*1000
}

func (s activitySchedule) entry(p *PeriodView, nowMS int64) *EntryWindow {
	e := &EntryWindow{ServerNowMS: nowMS, State: "unavailable"}
	if p.State == "closed" || nowMS >= p.EndsAt*1000 {
		e.State = "ended"
		return e
	}
	if !s.start.Valid || !s.end.Valid || p.State != "open" {
		return e
	}
	opens := max(s.start.Int64, p.StartsAt)
	closes := min(s.end.Int64, p.EndsAt)
	if opens >= closes {
		return e
	}
	e.StartsAt, e.EndsAt = &opens, &closes
	switch {
	case nowMS >= closes*1000:
		e.State = "ended"
	case p.Paused || s.paused != 0:
		e.State = "paused"
	case nowMS < opens*1000:
		e.State = "scheduled"
	case s.open(nowMS) && availablePeriod(p.State, p.StartsAt, p.EndsAt, nowMS):
		e.State = "open"
	}
	return e
}
