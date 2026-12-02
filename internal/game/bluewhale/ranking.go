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
	Rank       string           `json:"rank"`
	Score      int              `json:"score"`
	AchievedAt int64            `json:"achieved_at"`
	IsMe       bool             `json:"is_me"`
	Identity   ranking.Identity `json:"identity"`
}
type Board struct {
	AsOf int64     `json:"as_of"`
	Mode string    `json:"mode"`
	Rows []RankRow `json:"rows"`
	Me   *RankRow  `json:"me"`
}

func (s *Service) Leaderboard(ctx context.Context, user int64, mode string) (Board, error) {
	if !config.ValidMode(mode) {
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
	out := Board{AsOf: now, Mode: mode, Rows: []RankRow{}}
	const profile = `SELECT b.user_id,b.score,b.achieved_at,CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
 FROM game_bluewhale_bests b JOIN users u ON b.user_id=u.id LEFT JOIN game_user_preferences p ON p.user_id=u.id WHERE b.mode=? AND u.is_admin=0 `
	read := func(src interface{ Scan(...any) error }) (RankRow, error) {
		var row RankRow
		var owner int64
		var public bool
		var name, nick, discord, avatar, guild string
		err := src.Scan(&owner, &row.Score, &row.AchievedAt, &public, &name, &nick, &discord, &avatar, &guild)
		row.IsMe = owner == user
		row.Identity = ranking.ProfileIdentity(public, name, nick, discord, avatar, guild)
		return row, err
	}
	rows, err := tx.QueryContext(ctx, profile+`ORDER BY b.score DESC,b.achieved_at,b.user_id LIMIT 20`, now, mode)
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
	me, err := read(tx.QueryRowContext(ctx, profile+`AND b.user_id=?`, now, mode, user))
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return Board{}, err
	}
	var rank int64
	err = tx.QueryRowContext(ctx, `SELECT 1+count(*) FROM game_bluewhale_bests b JOIN users u ON b.user_id=u.id WHERE mode=? AND u.is_admin=0 AND (score>? OR (score=? AND (achieved_at,user_id)<(?,?)))`, mode, me.Score, me.Score, me.AchievedAt, user).Scan(&rank)
	if err != nil {
		return Board{}, err
	}
	me.Rank = strconv.FormatInt(rank, 10)
	out.Me = &me
	return out, nil
}
