package useractivity

import (
	"context"
	"database/sql"
	"errors"
	"math/bits"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

// Clauses are ANDed. Each clause accepts any of its sources. Absences
// ("without") are evaluated over the same interval, never per request.
type Criteria struct {
	Any     [][]string `json:"any"`
	Without []string   `json:"without"`
}

type Query struct {
	From, Through, Grain string
	Criteria
}

type Window struct {
	From     string `json:"from"`
	Through  string `json:"through"`
	Days     int    `json:"days"`
	Observed int    `json:"observed"`
	Active   int    `json:"active"`
	Current  int    `json:"current"`
	Start    int64  `json:"-"`
	End      int64  `json:"-"`
}

type Breakdown struct {
	Category
	Day      int `json:"day"`
	Week     int `json:"week"`
	Month    int `json:"month"`
	Period   int `json:"period"`
	Matching int `json:"matching"`
}

type Report struct {
	Now        int64       `json:"now"`
	Offset     *int64      `json:"offset_minutes"`
	StartedAt  *int64      `json:"started_at"`
	Earliest   string      `json:"earliest"`
	Today      string      `json:"today"`
	Grain      string      `json:"grain"`
	Registered int         `json:"registered"`
	Filter     Criteria    `json:"filter"`
	Day        Window      `json:"day"`
	Week       Window      `json:"week"`
	Month      Window      `json:"month"`
	Period     Window      `json:"period"`
	Previous   Window      `json:"previous"`
	Trend      []Window    `json:"trend"`
	Categories []Breakdown `json:"categories"`
	Groups     []Breakdown `json:"groups"`
}

type match struct {
	any     [][]Source
	without []Source
}

func sources(keys []string) ([]Source, error) {
	if len(keys) > SourceCount {
		return nil, ErrInvalid
	}
	result := make([]Source, len(keys))
	for i, k := range keys {
		id := Find(k)
		if !id.Valid() {
			return nil, ErrInvalid
		}
		result[i] = id
	}
	return result, nil
}

func (q *Criteria) compile() (match, error) {
	var filter match
	if len(q.Any) == 0 {
		keys := make([]string, 0, SourceCount-1)
		for id, c := range catalog {
			if id > 0 && Source(id) != Login {
				keys = append(keys, c.Key)
			}
		}
		q.Any = [][]string{keys}
	}
	if len(q.Any) > SourceCount {
		return filter, ErrInvalid
	}
	for _, clause := range q.Any {
		ids, err := sources(clause)
		if err != nil || len(ids) == 0 {
			return filter, ErrInvalid
		}
		filter.any = append(filter.any, ids)
	}
	if q.Without == nil {
		q.Without = []string{}
	}
	var err error
	filter.without, err = sources(q.Without)
	return filter, err
}

type flags [SourceCount + 1]uint64
type bands map[int64]*flags

func (b bands) note(band int64, source Source, value uint64) {
	row := b[band]
	if row == nil {
		row = &flags{}
		b[band] = row
	}
	row[source] |= value
}

func (f *flags) union(ids []Source) uint64 {
	var result uint64
	for _, id := range ids {
		result |= f[id]
	}
	return result
}

func (f *flags) users(query match) uint64 {
	mask := ^f.union(query.without)
	for _, clause := range query.any {
		mask &= f.union(clause)
		if mask == 0 {
			break
		}
	}
	return mask
}

type counter struct {
	filter     match
	registered map[int64]uint64
	groups     [][]Source
}

func (c counter) finish(window *Window, b bands, report *Report) {
	for band, line := range b {
		mask := line.users(c.filter)
		window.Active += bits.OnesCount64(mask)
		window.Current += bits.OnesCount64(mask & c.registered[band])
		if report == nil {
			continue
		}
		for i := range report.Categories {
			report.add(&report.Categories[i], window, mask, line[i+1])
		}
		for i, group := range c.groups {
			report.add(&report.Groups[i], window, mask, line.union(group))
		}
	}
}

func (r *Report) add(dest *Breakdown, window *Window, mask, value uint64) {
	count := bits.OnesCount64(value)
	switch window {
	case &r.Day:
		dest.Day += count
	case &r.Week:
		dest.Week += count
	case &r.Month:
		dest.Month += count
	case &r.Period:
		dest.Period += count
		dest.Matching += bits.OnesCount64(value & mask)
	}
}

func parseDay(s string, minutes int64) (int64, error) {
	date, err := time.Parse(time.DateOnly, s)
	if err != nil {
		return 0, ErrInvalid
	}
	return date.Unix() - minutes*60, nil
}

// Clip the first and last calendar weeks (Monday start) or months to the query.
func bucketEnd(start, minutes int64, grain string) int64 {
	t := time.Unix(start+minutes*60, 0).UTC()
	switch grain {
	case "month":
		return time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, time.UTC).Unix() - minutes*60
	case "week":
		return start + SecondsPerDay*int64(7-(int(t.Weekday())+6)%7)
	default:
		return start + SecondsPerDay
	}
}

func (r *Report) ranges(query Query) error {
	minutes := *r.Offset
	today := db.SiteDayKey(r.Now, minutes)
	earliest := firstKept(today)
	r.Today = localDate(today, minutes)
	r.Earliest = localDate(earliest, minutes)
	last := today
	var err error
	if query.Through != "" {
		last, err = parseDay(query.Through, minutes)
		if err != nil || last > today || last < earliest {
			return ErrInvalid
		}
	}
	first := max(earliest, last-29*SecondsPerDay)
	if query.From != "" {
		first, err = parseDay(query.From, minutes)
		if err != nil || first > last || first < earliest {
			return ErrInvalid
		}
	}
	end := last + SecondsPerDay
	coverage := today + SecondsPerDay
	if r.StartedAt != nil {
		coverage = max(earliest, db.SiteDayKey(*r.StartedAt, minutes))
	}
	window := func(a, b int64) Window {
		return Window{From: localDate(a, minutes), Through: localDate(b-SecondsPerDay, minutes),
			Days: int((b - a) / SecondsPerDay), Observed: int(max(0, b-max(a, coverage)) / SecondsPerDay),
			Start: a, End: b}
	}
	r.Day = window(last, end)
	r.Week = window(end-7*SecondsPerDay, end)
	r.Month = window(end-30*SecondsPerDay, end)
	r.Period = window(first, end)
	r.Previous = window(first-(end-first), first)
	for a := first; a < end; {
		b := min(end, bucketEnd(a, minutes, r.Grain))
		r.Trend = append(r.Trend, window(a, b))
		a = b
	}
	return nil
}

func (c *counter) accounts(ctx context.Context, tx *sql.Tx, r *Report) error {
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE is_admin=0`).Scan(&r.Registered); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT m.slot FROM audience_members m JOIN users u ON u.id=m.user_id WHERE u.is_admin=0`)
	if err != nil {
		return err
	}
	defer rows.Close()
	c.registered = make(map[int64]uint64, r.Registered/64+1)
	for rows.Next() {
		var slot int64
		if err = rows.Scan(&slot); err != nil {
			return err
		}
		band, bit := splitSlot(slot)
		c.registered[band] |= uint64(bit)
	}
	return rows.Err()
}

// ReportTx must run inside the caller's authorized admin read transaction.
// All counts use that single snapshot. Nothing here exposes a member list.
func ReportTx(ctx context.Context, tx *sql.Tx, now int64, query Query) (Report, error) {
	r := Report{Now: now, Grain: query.Grain, Filter: query.Criteria, Trend: []Window{}}
	if tx == nil || !validTime(now) {
		return r, ErrInvalid
	}
	if r.Grain == "" {
		r.Grain = "day"
	}
	if r.Grain != "day" && r.Grain != "week" && r.Grain != "month" {
		return r, ErrInvalid
	}
	var c counter
	var err error
	c.filter, err = r.Filter.compile()
	if err != nil {
		return r, err
	}
	groups := map[string]int{}
	for i, category := range catalog[1:] {
		r.Categories = append(r.Categories, Breakdown{Category: category})
		index, ok := groups[category.Group]
		if !ok {
			index = len(c.groups)
			groups[category.Group] = index
			c.groups = append(c.groups, nil)
			r.Groups = append(r.Groups, Breakdown{Category: Category{Key: category.Group, Group: category.Group}})
		}
		c.groups[index] = append(c.groups[index], Source(i+1))
	}
	var offset int64
	err = tx.QueryRowContext(ctx, `SELECT offset_minutes,started_at FROM audience_clock WHERE id=1`).Scan(&offset, &r.StartedAt)
	if errors.Is(err, sql.ErrNoRows) {
		var configured int
		configured, err = db.ResolveSiteTimezoneTx(ctx, tx)
		offset = int64(configured)
	}
	if errors.Is(err, db.ErrTimezoneUnavailable) {
		return r, nil
	}
	if err != nil {
		return r, err
	}
	r.Offset = &offset
	if err = r.ranges(query); err != nil {
		return r, err
	}
	if err = c.accounts(ctx, tx, &r); err != nil {
		return r, err
	}
	if r.StartedAt == nil {
		return r, nil
	}
	err = c.scan(ctx, tx, &r)
	return r, err
}

// The table is ordered by site day, band and source. Only the current trend
// bucket, comparison period and four summary windows need working storage.
// Apply intersections AFTER accumulating each interval: a person can play
// on Monday and use an API on Thursday and match both for the week.
func (c counter) scan(ctx context.Context, tx *sql.Tx, r *Report) error {
	first := max(firstKept(db.SiteDayKey(r.Now, *r.Offset)), min(r.Previous.Start, r.Month.Start))
	rows, err := tx.QueryContext(ctx, `SELECT day_key,band,source,members FROM audience_days
 WHERE day_key>=? AND day_key<? ORDER BY day_key,band,source`, first, r.Period.End)
	if err != nil {
		return err
	}
	defer rows.Close()
	daily, weekly, monthly, period, previous, bucket := bands{}, bands{}, bands{}, bands{}, bands{}, bands{}
	cursor := 0
	var d, band, raw int64
	var source Source
	for rows.Next() {
		if err = rows.Scan(&d, &band, &source, &raw); err != nil {
			return err
		}
		if !source.Valid() {
			return errors.New("useractivity: unknown stored category")
		}
		value := uint64(raw)
		if d >= r.Month.Start {
			monthly.note(band, source, value)
			if d >= r.Week.Start {
				weekly.note(band, source, value)
				if d >= r.Day.Start {
					daily.note(band, source, value)
				}
			}
		}
		if d < r.Period.Start {
			if d >= r.Previous.Start {
				previous.note(band, source, value)
			}
			continue
		}
		period.note(band, source, value)
		for d >= r.Trend[cursor].End {
			c.finish(&r.Trend[cursor], bucket, nil)
			clear(bucket)
			cursor++
		}
		bucket.note(band, source, value)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	c.finish(&r.Trend[cursor], bucket, nil)
	c.finish(&r.Previous, previous, nil)
	c.finish(&r.Day, daily, r)
	c.finish(&r.Week, weekly, r)
	c.finish(&r.Month, monthly, r)
	c.finish(&r.Period, period, r)
	return ctx.Err()
}
