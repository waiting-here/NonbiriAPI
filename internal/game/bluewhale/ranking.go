package bluewhale

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/ranking"
)

type RankRow struct {
	Rank           string           `json:"rank"`
	Score          int              `json:"score"`
	ElapsedSeconds int              `json:"elapsed_seconds"`
	AchievedAt     int64            `json:"achieved_at"`
	IsMe           bool             `json:"is_me"`
	Identity       ranking.Identity `json:"identity"`
}

type Board struct {
	AsOf   int64     `json:"as_of"`
	Mode   string    `json:"mode"`
	Board  string    `json:"board"`
	Window string    `json:"window"`
	Rows   []RankRow `json:"rows"`
	Me     *RankRow  `json:"me"`
}

func (s *Service) Leaderboard(ctx context.Context, user int64, mode, board, window string) (Board, error) {
	if board == "" {
		board = "speedrun"
	}
	if window == "" {
		window = "7d"
	}
	if !config.ValidMode(mode) || (board != "speedrun" && board != "score") || (window != "7d" && window != "30d" && window != "all") {
		return Board{}, ErrInvalid
	}
	tx, nowMS, err := s.beginRead(ctx)
	if err != nil {
		return Board{}, err
	}
	defer tx.Rollback()
	now := nowMS / 1000
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return Board{}, err
	}
	out := Board{AsOf: now, Mode: mode, Board: board, Window: window, Rows: []RankRow{}}
	read := func(src interface{ Scan(...any) error }) (RankRow, int64, error) {
		var row RankRow
		var owner, rankSeq int64
		var public bool
		var name, nick, discord, avatar, guild string
		err := src.Scan(&owner, &row.Score, &row.ElapsedSeconds, &row.AchievedAt, &rankSeq, &public, &name, &nick, &discord, &avatar, &guild)
		row.IsMe = owner == user
		row.Identity = ranking.ProfileIdentity(public, name, nick, discord, avatar, guild)
		return row, rankSeq, err
	}
	if window == "all" {
		return s.leaderboardAll(ctx, tx, user, now, out, read)
	}
	cutoff := now - 7*86400
	if window == "30d" {
		cutoff = now - 30*86400
	}
	return s.leaderboardWindow(ctx, tx, user, now, cutoff, out, read)
}

func (s *Service) leaderboardAll(ctx context.Context, tx *sql.Tx, user, now int64, out Board, read func(interface{ Scan(...any) error }) (RankRow, int64, error)) (Board, error) {
	const selectCols = `SELECT b.user_id,b.score,b.elapsed_seconds,b.achieved_at,b.rank_seq,CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
 FROM game_bluewhale_bests b JOIN users u ON b.user_id=u.id LEFT JOIN game_user_preferences p ON p.user_id=u.id `
	var topSQL, meSQL string
	if out.Board == "speedrun" {
		topSQL = selectCols + `WHERE b.mode=? AND b.board='speedrun' AND b.rank_seq>0 AND u.is_admin=0 ORDER BY b.elapsed_seconds ASC,b.score DESC,b.rank_seq ASC LIMIT 20`
		meSQL = selectCols + `WHERE b.mode=? AND b.board='speedrun' AND b.rank_seq>0 AND u.is_admin=0 AND b.user_id=?`
	} else {
		topSQL = selectCols + `WHERE b.mode=? AND b.board='score' AND b.rank_seq>0 AND u.is_admin=0 ORDER BY b.score DESC,b.rank_seq ASC LIMIT 20`
		meSQL = selectCols + `WHERE b.mode=? AND b.board='score' AND b.rank_seq>0 AND u.is_admin=0 AND b.user_id=?`
	}
	rows, err := tx.QueryContext(ctx, topSQL, now, out.Mode)
	if err != nil {
		return Board{}, err
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		row, _, err := read(rows)
		if err != nil {
			return Board{}, err
		}
		row.Rank = strconv.Itoa(len(out.Rows) + 1)
		found = found || row.IsMe
		out.Rows = append(out.Rows, row)
	}
	if err = rows.Err(); err != nil {
		return Board{}, err
	}
	if found || len(out.Rows) < 20 {
		return out, nil
	}
	me, meSeq, err := read(tx.QueryRowContext(ctx, meSQL, now, out.Mode, user))
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return Board{}, err
	}
	var rank int64
	if out.Board == "speedrun" {
		err = tx.QueryRowContext(ctx, `SELECT 1+COUNT(*) FROM game_bluewhale_bests b JOIN users u ON b.user_id=u.id WHERE b.mode=? AND b.board='speedrun' AND b.rank_seq>0 AND u.is_admin=0 AND (b.elapsed_seconds<? OR (b.elapsed_seconds=? AND (b.score>? OR (b.score=? AND b.rank_seq<?))))`,
			out.Mode, me.ElapsedSeconds, me.ElapsedSeconds, me.Score, me.Score, meSeq).Scan(&rank)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT 1+COUNT(*) FROM game_bluewhale_bests b JOIN users u ON b.user_id=u.id WHERE b.mode=? AND b.board='score' AND b.rank_seq>0 AND u.is_admin=0 AND (b.score>? OR (b.score=? AND b.rank_seq<?))`,
			out.Mode, me.Score, me.Score, meSeq).Scan(&rank)
	}
	if err != nil {
		return Board{}, err
	}
	me.Rank = strconv.FormatInt(rank, 10)
	out.Me = &me
	return out, nil
}

func (s *Service) leaderboardWindow(ctx context.Context, tx *sql.Tx, user, now, cutoff int64, out Board, read func(interface{ Scan(...any) error }) (RankRow, int64, error)) (Board, error) {
	var topSQL, meSQL string
	if out.Board == "speedrun" {
		topSQL = `WITH ranked AS (
 SELECT s.user_id,s.score,s.elapsed_seconds,s.terminal_at AS achieved_at,s.rank_seq,
  ROW_NUMBER() OVER (PARTITION BY s.user_id ORDER BY s.elapsed_seconds ASC,s.score DESC,s.rank_seq ASC) AS rn
 FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id
 WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status='completed' AND u.is_admin=0
)
SELECT ranked.user_id,ranked.score,ranked.elapsed_seconds,ranked.achieved_at,ranked.rank_seq,
 CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
 u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
FROM ranked JOIN users u ON u.id=ranked.user_id LEFT JOIN game_user_preferences p ON p.user_id=u.id
WHERE ranked.rn=1
ORDER BY ranked.elapsed_seconds ASC,ranked.score DESC,ranked.rank_seq ASC
LIMIT 20`
		meSQL = `SELECT s.user_id,s.score,s.elapsed_seconds,s.terminal_at,s.rank_seq,
 CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
 u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN game_user_preferences p ON p.user_id=u.id
WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status='completed' AND s.user_id=? AND u.is_admin=0
ORDER BY s.elapsed_seconds ASC,s.score DESC,s.rank_seq ASC
LIMIT 1`
	} else {
		topSQL = `WITH ranked AS (
 SELECT s.user_id,s.score,s.elapsed_seconds,s.terminal_at AS achieved_at,s.rank_seq,
  ROW_NUMBER() OVER (PARTITION BY s.user_id ORDER BY s.score DESC,s.rank_seq ASC) AS rn
 FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id
 WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status IN ('completed','returned','failed') AND u.is_admin=0
)
SELECT ranked.user_id,ranked.score,ranked.elapsed_seconds,ranked.achieved_at,ranked.rank_seq,
 CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
 u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
FROM ranked JOIN users u ON u.id=ranked.user_id LEFT JOIN game_user_preferences p ON p.user_id=u.id
WHERE ranked.rn=1
ORDER BY ranked.score DESC,ranked.rank_seq ASC
LIMIT 20`
		meSQL = `SELECT s.user_id,s.score,s.elapsed_seconds,s.terminal_at,s.rank_seq,
 CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
 u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN game_user_preferences p ON p.user_id=u.id
WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status IN ('completed','returned','failed') AND s.user_id=? AND u.is_admin=0
ORDER BY s.score DESC,s.rank_seq ASC
LIMIT 1`
	}
	rows, err := tx.QueryContext(ctx, topSQL, out.Mode, cutoff, now)
	if err != nil {
		return Board{}, err
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		row, _, err := read(rows)
		if err != nil {
			return Board{}, err
		}
		row.Rank = strconv.Itoa(len(out.Rows) + 1)
		found = found || row.IsMe
		out.Rows = append(out.Rows, row)
	}
	if err = rows.Err(); err != nil {
		return Board{}, err
	}
	if found || len(out.Rows) < 20 {
		return out, nil
	}
	me, meSeq, err := read(tx.QueryRowContext(ctx, meSQL, now, out.Mode, cutoff, user))
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return Board{}, err
	}
	var rank int64
	if out.Board == "speedrun" {
		err = tx.QueryRowContext(ctx, `SELECT 1+COUNT(DISTINCT s.user_id) FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status='completed' AND u.is_admin=0 AND (s.elapsed_seconds<? OR (s.elapsed_seconds=? AND (s.score>? OR (s.score=? AND s.rank_seq<?))))`,
			out.Mode, cutoff, me.ElapsedSeconds, me.ElapsedSeconds, me.Score, me.Score, meSeq).Scan(&rank)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT 1+COUNT(DISTINCT s.user_id) FROM game_bluewhale_sessions s JOIN users u ON u.id=s.user_id WHERE s.mode=? AND s.rank_seq>0 AND s.terminal_at>? AND s.status IN ('completed','returned','failed') AND u.is_admin=0 AND (s.score>? OR (s.score=? AND s.rank_seq<?))`,
			out.Mode, cutoff, me.Score, me.Score, meSeq).Scan(&rank)
	}
	if err != nil {
		return Board{}, err
	}
	me.Rank = strconv.FormatInt(rank, 10)
	out.Me = &me
	return out, nil
}
