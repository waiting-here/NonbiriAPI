package useractivity

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

// Source values are persisted. Keep assigned numbers stable across releases.
// The public name is used in exports and filters. The storage ID never leaves
// this package's consumers on the server.
type Source int

const (
	Login         Source = 1
	CharityAPI    Source = 2
	PersonalAPI   Source = 3
	CheckIn       Source = 4
	Welfare       Source = 5
	Thursday      Source = 6
	Loan          Source = 7
	PictureBook   Source = 8
	Gacha         Source = 9
	Rewards       Source = 10
	Attendance    Source = 11
	FatFish       Source = 12
	WhaleHaven    Source = 13
	Fishing       Source = 14
	LinkLink      Source = 15
	RPS           Source = 16
	Bidding       Source = 17
	Blackjack     Source = 18
	Likes         Source = 19
	Gwent         Source = 20
	BlueWhale     Source = 21
	SteadyCatch   Source = 22
	LakeNotes     Source = 23
	PersonalSetup Source = 24
	Donation      Source = 25
	CallingKey    Source = 26
	GameCheckIn   Source = 27
)

type Category struct {
	Key   string `json:"key"`
	Group string `json:"group"`
}

// One game has one category, including both human and AI opponents.
var catalog = [...]Category{
	Login:         {"login", "login"},
	CharityAPI:    {"charity", "api"},
	PersonalAPI:   {"personal", "api"},
	PersonalSetup: {"setup", "services"},
	Donation:      {"donation", "services"},
	CallingKey:    {"calling_key", "services"},
	CheckIn:       {"checkin", "rewards"},
	GameCheckIn:   {"game_checkin", "rewards"},
	Welfare:       {"welfare", "rewards"},
	Thursday:      {"thursday", "rewards"},
	Loan:          {"loan", "rewards"},
	Rewards:       {"redemption", "rewards"},
	PictureBook:   {"picture_book", "activities"},
	Attendance:    {"attendance", "activities"},
	Gacha:         {"gacha", "activities"},
	FatFish:       {"fatfish", "activities"},
	WhaleHaven:    {"whalehaven", "games"},
	Fishing:       {"fishing", "games"},
	LinkLink:      {"linklink", "games"},
	RPS:           {"rps", "games"},
	Bidding:       {"bidding", "games"},
	Blackjack:     {"blackjack", "games"},
	Likes:         {"likes", "games"},
	Gwent:         {"gwent", "games"},
	BlueWhale:     {"bluewhale", "games"},
	SteadyCatch:   {"steadycatch", "games"},
	LakeNotes:     {"lakenotes", "games"},
}

const (
	SourceCount         = len(catalog) - 1
	DaysKept            = 400
	SecondsPerDay int64 = 86400
)

func Categories() []Category {
	return append([]Category(nil), catalog[1:]...)
}

func Find(key string) Source {
	for i, category := range catalog {
		if category.Key == key {
			return Source(i)
		}
	}
	return 0
}

func (s Source) Valid() bool {
	return s > 0 && int(s) <= SourceCount && catalog[s].Key != ""
}

// ObserveTx only measures participation. Some actions (e.g. saving a service)
// are useful for statistics without changing the inactivity policy clock.
func ObserveTx(ctx context.Context, tx *sql.Tx, userID, at int64, source Source) error {
	if tx == nil || userID < 1 || !validTime(at) || !source.Valid() {
		return ErrInvalid
	}
	var slot, offset sql.NullInt64
	err := tx.QueryRowContext(ctx, `SELECT m.slot,c.offset_minutes
   FROM users u LEFT JOIN audience_members m ON m.user_id=u.id
   LEFT JOIN audience_clock c ON c.id=1
   WHERE u.id=? AND u.is_admin=0 AND (u.is_banned=0 OR u.banned_until<=?)`, userID, at).Scan(&slot, &offset)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !offset.Valid {
		// New installs can receive requests before the owner chooses a site day.
		// Do not silently stamp those requests in the host's timezone.
		minutes, err := db.ResolveSiteTimezoneTx(ctx, tx)
		if errors.Is(err, db.ErrTimezoneUnavailable) {
			return nil
		}
		if err != nil {
			return err
		}
		if err = db.FreezeSiteTimezoneTx(ctx, tx, at); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO audience_clock(id,started_at,offset_minutes) VALUES(1,?,?)`, at, minutes); err != nil {
			return err
		}
		offset.Int64 = int64(minutes)
	}
	if !slot.Valid {
		if err = tx.QueryRowContext(ctx, `INSERT INTO audience_members(user_id) VALUES(?) RETURNING slot`, userID).Scan(&slot); err != nil {
			return err
		}
	}
	// Pack 64 accounts into one signed SQLite integer. OR is idempotent, even
	// for the sign bit. Repeated actions need no second history write that day.
	band, bit := splitSlot(slot.Int64)
	_, err = tx.ExecContext(ctx, `INSERT INTO audience_days(day_key,band,source,members) VALUES(?,?,?,?)
 ON CONFLICT(day_key,band,source) DO UPDATE SET members=members|excluded.members
 WHERE (members&excluded.members)=0`, db.SiteDayKey(at, offset.Int64), band, source, bit)
	return err
}

func splitSlot(slot int64) (int64, int64) {
	return (slot - 1) / 64, int64(1) << ((slot - 1) % 64)
}
