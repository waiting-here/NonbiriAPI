package bluewhale

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/game/ranking"
)

// RankMark is constructed from a verified replay. Never accept it in a request.
// Progress is one for a completed speedrun, half-watches for endless,
// defeated bosses for boss rush, or delivered groups for escort.
type RankMark struct {
	Mode       string `json:"mode"`
	Challenge  int    `json:"challenge"`
	Progress   int    `json:"progress"`
	Centis     int    `json:"elapsed_centis"`
	Score      int    `json:"score"`
	Overloads  int    `json:"overloads"`
	LossTenths int    `json:"loss_tenths"`
	Build      string `json:"build"`
	Live       bool   `json:"live"`
}

type RankRow struct {
	RankMark
	Rank     string           `json:"rank"`
	IsMe     bool             `json:"is_me"`
	Identity ranking.Identity `json:"identity"`
}

type Board struct {
	AsOf      int64     `json:"as_of"`
	Mode      string    `json:"mode"`
	Challenge *int      `json:"challenge,omitempty"`
	Window    string    `json:"window"`
	Rows      []RankRow `json:"rows"`
	Me        *RankRow  `json:"me"`
}

const allChallenges = -1
const rankTuple = "(neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score)"
const rankParams = "(?,?,?,?,?,?)"

func ranksByChallenge(mode string) bool {
	return mode == "express" || mode == "voyage" || mode == "endless"
}
func (m RankMark) order() [6]int {
	return [6]int{-m.Challenge, -m.Progress, m.Overloads, m.LossTenths, m.Centis, -m.Score}
}

// publishRank runs once per new milestone in the same transaction as its receipt.
// The return value concerns the player's all-time best at this challenge level.
func publishRank(ctx context.Context, tx *sql.Tx, user int64, session string, m RankMark, now int64) (bool, error) {
	if !config.ValidMode(m.Mode) || m.Progress < 1 || m.Challenge < 0 || m.Challenge > replay.MaxChallenge || !ranksByChallenge(m.Mode) && m.Challenge != 0 {
		return false, ErrInvalid
	}
	switch m.Mode {
	case "express", "voyage":
		if m.Live || m.Progress != 1 {
			return false, ErrInvalid
		}
	case "endless":
		if m.Progress < 9 {
			return false, ErrInvalid
		}
	case "bossrush":
		if m.Progress > 10 {
			return false, ErrInvalid
		}
	case "escort":
		if m.Live || m.Progress > 3 {
			return false, ErrInvalid
		}
	}
	if m.Mode != "escort" {
		m.Overloads, m.LossTenths = 0, 0
	}
	if m.Mode != "bossrush" {
		m.Build = ""
	}
	best, err := m.insert(ctx, tx, user, session, allChallenges, now)
	if err != nil || !ranksByChallenge(m.Mode) {
		return best, err
	}
	return m.insert(ctx, tx, user, session, m.Challenge, now)
}

// Earlier, weaker records cannot win any later window. A score dated
// after this confirmation still matters when this one expires first.
// For normally ordered scores, previous is the time of the closest better
// or equal result. A reversed confirmation uses the earliest non-lifetime
// boundary (0) and is compared with the player's other scores at read time.
func (m RankMark) insert(ctx context.Context, tx *sql.Tx, user int64, session string, lane int, now int64) (bool, error) {
	k := m.order()
	const ownLane = `user_id=? AND mode=? AND lane=? AND `
	args := []any{user, m.Mode, lane, k[0], k[1], k[2], k[3], k[4], k[5]}
	_, err := tx.ExecContext(ctx, `DELETE FROM game_bluewhale_bests WHERE `+ownLane+rankTuple+` > `+rankParams+` AND achieved_at<=?`,
		append(args, now)...)
	if err != nil {
		return false, err
	}
	// Only future, weaker records can remain in that index range. They
	// cannot win until the newly confirmed, stronger result ages out.
	_, err = tx.ExecContext(ctx, `UPDATE game_bluewhale_bests SET previous=? WHERE `+ownLane+rankTuple+` > `+rankParams+` AND previous<>0 AND previous<?`,
		now, user, m.Mode, lane, k[0], k[1], k[2], k[3], k[4], k[5], now)
	if err != nil {
		return false, err
	}
	var prev int64
	err = tx.QueryRowContext(ctx, `SELECT achieved_at FROM game_bluewhale_bests WHERE `+ownLane+rankTuple+` <= `+rankParams+` AND previous<>0
 ORDER BY neg_challenge DESC,neg_progress DESC,overloads DESC,loss_tenths DESC,elapsed_centis DESC,neg_score DESC,rank_seq DESC LIMIT 1`, args...).Scan(&prev)
	if errors.Is(err, sql.ErrNoRows) {
		prev = -1
	} else if err != nil {
		return false, err
	}
	if prev >= now {
		// An equal or stronger result confirmed this second expires at
		// exactly the same time. Only earlier confirmations need a fallback.
		if prev == now || now == 0 {
			return false, nil
		}
		prev = 0
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO game_bluewhale_bests(user_id,session_id,mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,build,live,previous,achieved_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, user, session, m.Mode, lane, k[0], k[1], k[2], k[3], k[4], k[5], m.Build, m.Live, prev, now)
	return prev < 0 && err == nil, err
}

func closeRanks(ctx context.Context, tx *sql.Tx, user int64, session string) error {
	_, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_bests SET live=0 WHERE session_id=? AND user_id=? AND live=1`, session, user)
	return err
}

// Keep the ordered candidate index on the outside of the join. With real
// statistics SQLite can otherwise enumerate all users and sort their results.
const rankSelect = `SELECT b.user_id,-b.neg_challenge,-b.neg_progress,b.overloads,b.loss_tenths,b.elapsed_centis,-b.neg_score,b.build,b.live,
 CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
 u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
 FROM game_bluewhale_bests b CROSS JOIN users u ON u.id=b.user_id LEFT JOIN game_user_preferences p ON p.user_id=b.user_id `
const rankVisible = ` AND b.user_id NOT IN (SELECT id FROM users WHERE is_admin=1)`
const rankOrder = ` ORDER BY b.neg_challenge,b.neg_progress,b.overloads,b.loss_tenths,b.elapsed_centis,b.neg_score,b.rank_seq LIMIT 20`

// The indexed comparison is only needed for an out-of-order candidate.
// It also handles a genuine predecessor at the Unix epoch.
const rollingWinner = ` AND b.recent=1 AND b.previous<=? AND b.achieved_at>? AND b.achieved_at<=?
 AND (b.previous<>0 OR b.rank_seq=(
   SELECT other.rank_seq FROM game_bluewhale_bests other INDEXED BY idx_bluewhale_mine
   WHERE other.user_id=b.user_id AND other.mode=b.mode AND other.lane=b.lane
     AND other.recent=1 AND other.achieved_at>? AND other.achieved_at<=?
   ORDER BY other.neg_challenge,other.neg_progress,other.overloads,other.loss_tenths,
     other.elapsed_centis,other.neg_score,other.rank_seq LIMIT 1
 ))`

func (s *Service) Leaderboard(ctx context.Context, user int64, mode, challenge, window string) (Board, error) {
	if window == "" {
		window = "7d"
	}
	if !config.ValidMode(mode) || window != "7d" && window != "30d" && window != "all" {
		return Board{}, ErrInvalid
	}
	lane := allChallenges
	out := Board{Mode: mode, Window: window, Rows: []RankRow{}}
	if challenge != "" {
		a, err := strconv.Atoi(challenge)
		if err != nil || a < 0 || a > replay.MaxChallenge || strconv.Itoa(a) != challenge || !ranksByChallenge(mode) {
			return Board{}, ErrInvalid
		}
		lane = a
		out.Challenge = &a
	}
	tx, _, err := s.beginRead(ctx)
	if err != nil {
		return Board{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return Board{}, err
	}
	// Authorization has established the read snapshot. A result committed
	// while waiting for a connection already belongs to this board.
	out.AsOf = s.now().Unix()
	where := ` WHERE b.mode=? AND b.lane=?`
	args := []any{out.AsOf, mode, lane}
	if window == "all" {
		where += ` AND b.previous=-1`
	} else {
		days := int64(7)
		if window == "30d" {
			days = 30
		}
		cutoff := max(int64(-1), out.AsOf-days*86400)
		where += rollingWinner
		args = append(args, max(int64(0), cutoff), cutoff, out.AsOf, cutoff, out.AsOf)
	}
	read := func(src interface{ Scan(...any) error }) (RankRow, error) {
		var r RankRow
		var owner int64
		var public bool
		var name, nick, discord, avatar, guild string
		r.Mode = mode
		err := src.Scan(&owner, &r.Challenge, &r.Progress, &r.Overloads, &r.LossTenths, &r.Centis, &r.Score, &r.Build, &r.Live, &public, &name, &nick, &discord, &avatar, &guild)
		if err != nil {
			return RankRow{}, err
		}
		r.IsMe = owner == user
		r.Identity = ranking.ProfileIdentity(public, name, nick, discord, avatar, guild)
		return r, nil
	}
	rows, err := tx.QueryContext(ctx, rankSelect+where+rankVisible+rankOrder, args...)
	if err != nil {
		return Board{}, err
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		row, err := read(rows)
		if err != nil {
			return Board{}, err
		}
		n := len(out.Rows)
		if n > 0 && row.order() == out.Rows[n-1].order() {
			row.Rank = out.Rows[n-1].Rank
		} else {
			row.Rank = strconv.Itoa(n + 1)
		}
		found = found || row.IsMe
		out.Rows = append(out.Rows, row)
	}
	if err = rows.Err(); err != nil {
		return Board{}, err
	}
	if found || len(out.Rows) < 20 {
		return out, nil
	}
	me, err := read(tx.QueryRowContext(ctx, rankSelect+where+` AND b.user_id=? AND u.is_admin=0 LIMIT 1`, append(args, user)...))
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return Board{}, err
	}
	k := me.order()
	var rank int64
	err = tx.QueryRowContext(ctx, `SELECT 1+count(*) FROM game_bluewhale_bests b`+where+` AND `+rankTuple+` < `+rankParams+rankVisible, append(args[1:], k[0], k[1], k[2], k[3], k[4], k[5])...).Scan(&rank)
	if err != nil {
		return Board{}, err
	}
	me.Rank = strconv.FormatInt(rank, 10)
	out.Me = &me
	return out, nil
}

type ExportRank struct {
	RankMark
	Lane       int   `json:"lane"`
	AchievedAt int64 `json:"achieved_at"`
	RankSeq    int64 `json:"rank_seq"`
}

func exportRanks(ctx context.Context, tx *sql.Tx, user int64, limit int) ([]ExportRank, error) {
	rows, err := tx.QueryContext(ctx, `SELECT mode,lane,-neg_challenge,-neg_progress,overloads,loss_tenths,elapsed_centis,-neg_score,build,live,achieved_at,rank_seq FROM game_bluewhale_bests WHERE user_id=? ORDER BY mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,rank_seq LIMIT ?`, user, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExportRank{}
	for rows.Next() {
		if len(out) == limit {
			return nil, host.ErrResourceLimit
		}
		var v ExportRank
		if err = rows.Scan(&v.Mode, &v.Lane, &v.Challenge, &v.Progress, &v.Overloads, &v.LossTenths, &v.Centis, &v.Score, &v.Build, &v.Live, &v.AchievedAt, &v.RankSeq); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// Expiry is evaluated by the query. Maintenance only reclaims storage.
func (s *Service) pruneRanks(ctx context.Context, now int64, limit int) (bool, error) {
	const due = `SELECT EXISTS(SELECT 1 FROM game_bluewhale_bests WHERE recent=1 AND achieved_at<=?)`
	cutoff := now - retentionSeconds
	var pending bool
	if err := s.readDatabase.QueryRowContext(ctx, due, cutoff).Scan(&pending); err != nil || !pending {
		return false, err
	}
	tx, err := s.database.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	const batch = `(SELECT rank_seq FROM game_bluewhale_bests WHERE recent=1 AND achieved_at<=? ORDER BY achieved_at LIMIT ?)`
	res, err := tx.ExecContext(ctx, `DELETE FROM game_bluewhale_bests WHERE previous>=0 AND rank_seq IN `+batch, cutoff, limit)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if n < int64(limit) {
		if _, err = tx.ExecContext(ctx, `UPDATE game_bluewhale_bests SET recent=0 WHERE previous=-1 AND rank_seq IN `+batch, cutoff, int64(limit)-n); err != nil {
			return false, err
		}
	}
	if err = tx.QueryRowContext(ctx, due, cutoff).Scan(&pending); err != nil {
		return false, err
	}
	return pending, tx.Commit()
}
