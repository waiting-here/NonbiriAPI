package runtime

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	fishingconfig "github.com/waiting-here/NonbiriAPI/internal/game/fishing/config"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

type expiringFact struct {
	BatchID   string
	UserID    int64
	ExpiresAt int64
	Payout    db.U128
}

// expireRankFacts catches up only facts due at the frozen queryNow. It is
// exact-once and deterministic even when the worker runs late.
func (service *Service) expireRankFacts(ctx context.Context, queryNow int64, deadline time.Time) error {
	for {
		// The worker polls every second; an empty expiry queue needs no writer.
		// Due facts are selected again in the authoritative write transaction.
		var due bool
		if err := service.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_fishing_rank_facts WHERE aggregate_applied=1 AND expires_at<=?)`, queryNow).Scan(&due); err != nil {
			return classifyDB(err)
		}
		if !due {
			return nil
		}
		if !service.budgetNow().Before(deadline) {
			return ErrServiceUnavailable
		}
		tx, err := service.database.BeginTx(ctx, nil)
		if err != nil {
			return classifyDB(err)
		}
		rows, err := tx.QueryContext(ctx, `SELECT batch_id_text,user_id,expires_at,payout_total FROM game_fishing_rank_facts WHERE aggregate_applied=1 AND expires_at<=? ORDER BY expires_at,batch_id_text LIMIT ?`, queryNow, rankBatchSize)
		if err != nil {
			tx.Rollback()
			return classifyDB(err)
		}
		facts := make([]expiringFact, 0, rankBatchSize)
		for rows.Next() {
			var fact expiringFact
			var raw []byte
			if err = rows.Scan(&fact.BatchID, &fact.UserID, &fact.ExpiresAt, &raw); err != nil {
				rows.Close()
				tx.Rollback()
				return classifyDB(err)
			}
			fact.Payout, err = db.DecodeU128(raw)
			if err != nil {
				rows.Close()
				tx.Rollback()
				return ErrInvariant
			}
			facts = append(facts, fact)
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			tx.Rollback()
			return classifyDB(err)
		}
		rows.Close()
		for _, fact := range facts {
			if err = expireOneFact(ctx, tx, fact); err != nil {
				tx.Rollback()
				return err
			}
		}
		if err = tx.Commit(); err != nil {
			return classifyDB(err)
		}
		if len(facts) < rankBatchSize {
			return nil
		}
	}
}

// expireRankFactsInTx is the caller-owned transaction variant used by the
// lifecycle export rail. It applies the same frozen query_now and reducer as
// leaderboard reads without opening or committing an independent transaction.
func (service *Service) expireRankFactsInTx(ctx context.Context, tx *sql.Tx, queryNow int64, deadline time.Time) error {
	if tx == nil {
		return ErrInvariant
	}
	for {
		if !service.budgetNow().Before(deadline) {
			var due int
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_fishing_rank_facts WHERE aggregate_applied=1 AND expires_at<=?)`, queryNow).Scan(&due); err != nil {
				return classifyDB(err)
			}
			if due == 1 {
				return ErrServiceUnavailable
			}
			return nil
		}
		rows, err := tx.QueryContext(ctx, `SELECT batch_id_text,user_id,expires_at,payout_total FROM game_fishing_rank_facts WHERE aggregate_applied=1 AND expires_at<=? ORDER BY expires_at,batch_id_text LIMIT ?`, queryNow, rankBatchSize)
		if err != nil {
			return classifyDB(err)
		}
		facts := make([]expiringFact, 0, rankBatchSize)
		for rows.Next() {
			var fact expiringFact
			var raw []byte
			if err = rows.Scan(&fact.BatchID, &fact.UserID, &fact.ExpiresAt, &raw); err != nil {
				rows.Close()
				return classifyDB(err)
			}
			fact.Payout, err = db.DecodeU128(raw)
			if err != nil {
				rows.Close()
				return ErrInvariant
			}
			facts = append(facts, fact)
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return classifyDB(err)
		}
		if err = rows.Close(); err != nil {
			return classifyDB(err)
		}
		for _, fact := range facts {
			if err = expireOneFact(ctx, tx, fact); err != nil {
				return err
			}
		}
		if len(facts) < rankBatchSize {
			return nil
		}
	}
}

// The table constraint makes settled_at NULL for every reserved batch. A
// time-only candidate predicate therefore uses the existing covering index.
const terminalBatchCandidatesSQL = `SELECT id FROM game_fishing_batches WHERE settled_at<=? ORDER BY settled_at,id LIMIT ?`

func (service *Service) cleanupTerminalBatches(ctx context.Context, now int64) (processed int, resultErr error) {
	cutoff := batchCutoff(now)
	// The worker polls every second. An empty expiry queue needs no writer;
	// candidates are selected again in the write transaction when work is due.
	var due bool
	if err := service.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_fishing_batches WHERE settled_at<=?)`, cutoff).Scan(&due); err != nil {
		return 0, classifyDB(err)
	}
	if !due {
		return 0, nil
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, service.database, nil, "fishing_cleanup")
	if err != nil {
		return 0, classifyDB(err)
	}
	defer func() { finish(resultErr) }()
	processed, err = deleteTerminalBatches(ctx, tx, cutoff, workerBatchSize)
	if err != nil {
		return 0, err
	}
	if err = tx.Commit(); err != nil {
		return 0, classifyDB(err)
	}
	return processed, nil
}

// The periodic worker and the lifecycle sweep share the same ordered expiry
// range. A composite SET NULL keeps the best catch after its batch expires.
func deleteTerminalBatches(ctx context.Context, tx *sql.Tx, cutoff int64, limit int) (int, error) {
	result, err := tx.ExecContext(ctx, `DELETE FROM game_fishing_batches
WHERE id IN (`+terminalBatchCandidatesSQL+`)`, cutoff, limit)
	if err != nil {
		return 0, classifyDB(err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return 0, classifyDB(err)
	}
	return int(n), nil
}

func expireOneFact(ctx context.Context, tx *sql.Tx, fact expiringFact) error {
	var countRaw, totalRaw, revisionRaw []byte
	var achieved int64
	err := tx.QueryRowContext(ctx, `SELECT batch_count,total_payout,score_achieved_at,revision FROM game_fishing_rank_aggregates WHERE user_id=?`, fact.UserID).Scan(&countRaw, &totalRaw, &achieved, &revisionRaw)
	if err != nil {
		return ErrInvariant
	}
	count, err1 := db.DecodeU128(countRaw)
	total, err2 := db.DecodeU128(totalRaw)
	revision, err3 := db.DecodeU128(revisionRaw)
	if err1 != nil || err2 != nil || err3 != nil || count.Big().Sign() <= 0 || total.Big().Cmp(fact.Payout.Big()) < 0 {
		return ErrInvariant
	}
	if count.Big().Cmp(big.NewInt(1)) == 0 {
		if total.Big().Cmp(fact.Payout.Big()) != 0 {
			return ErrInvariant
		}
		result, err := tx.ExecContext(ctx, `DELETE FROM game_fishing_rank_aggregates WHERE user_id=? AND revision=?`, fact.UserID, revisionRaw)
		if err != nil {
			return classifyDB(err)
		}
		changed, _ := result.RowsAffected()
		if changed != 1 {
			return ErrConflict
		}
	} else {
		nextCount, _ := db.U128FromBig(new(big.Int).Sub(count.Big(), big.NewInt(1)))
		nextTotal, _ := db.U128FromBig(new(big.Int).Sub(total.Big(), fact.Payout.Big()))
		nextRevision, revisionErr := db.U128FromBig(new(big.Int).Add(revision.Big(), big.NewInt(1)))
		if revisionErr != nil {
			return ErrInvariant
		}
		if fact.Payout.Big().Sign() != 0 {
			achieved = fact.ExpiresAt
		}
		result, writeErr := tx.ExecContext(ctx, `UPDATE game_fishing_rank_aggregates SET batch_count=?,total_payout=?,score_achieved_at=?,revision=?,updated_at=? WHERE user_id=? AND revision=?`, db.EncodeU128(nextCount), db.EncodeU128(nextTotal), achieved, db.EncodeU128(nextRevision), fact.ExpiresAt, fact.UserID, revisionRaw)
		if writeErr != nil {
			return classifyDB(writeErr)
		}
		changed, _ := result.RowsAffected()
		if changed != 1 {
			return ErrConflict
		}
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM game_fishing_rank_facts WHERE batch_id_text=? AND aggregate_applied=1`, fact.BatchID)
	if err != nil {
		return classifyDB(err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return ErrConflict
	}
	return nil
}

func (service *Service) FishingLeaderboard(ctx context.Context, userID int64, board string) (result FishingLeaderboard, err error) {
	if userID <= 0 || fishingconfig.Descriptor().ResolveBoard(board) != nil {
		return FishingLeaderboard{}, ErrInvalidRequest
	}
	queryNow := service.now().UTC().Unix()
	operation := "fishing_rank_" + board
	if board == "total" {
		expired := observability.DatabasePhase(ctx, operation, "expire")
		err = service.expireRankFacts(ctx, queryNow, service.budgetNow().Add(rankBudget))
		expired(err)
		if err != nil {
			return FishingLeaderboard{}, err
		}
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, service.readDatabase, &sql.TxOptions{ReadOnly: true}, operation)
	if err != nil {
		return FishingLeaderboard{}, classifyDB(err)
	}
	defer func() { finish(err) }()
	if service.beforeLeaderboardQuery != nil {
		if err := service.beforeLeaderboardQuery(ctx, tx); err != nil {
			return FishingLeaderboard{}, classifyDB(err)
		}
	}
	if board == "single" {
		return querySingleLeaderboard(ctx, tx, userID, queryNow)
	}
	if board == "recent_single" {
		queryCtx, cancel := context.WithTimeout(ctx, rankBudget)
		defer cancel()
		result, err = queryRecentSingleLeaderboard(queryCtx, tx, userID, queryNow)
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			return FishingLeaderboard{}, ErrServiceUnavailable
		}
		return result, err
	}
	return queryTotalLeaderboard(ctx, tx, userID, queryNow)
}

type rankIdentity struct {
	UserID                                              int64
	Public                                              bool
	Username, GuildNick, DiscordID, Avatar, GuildAvatar string
}

// The ranking sources reference users. Exclude the single administrator
// before numbering, then read current privacy and identity for at most 21 rows.
const projectRankedAnglers = `
SELECT r.*,CASE WHEN u.is_banned=1 AND (u.banned_until IS NULL OR u.banned_until>?) THEN 0 ELSE COALESCE(p.game_profile_public,u.game_profile_public) END,
u.username,u.guild_nick,COALESCE(u.discord_id,''),u.avatar,u.guild_avatar_url
FROM ranked r CROSS JOIN users u ON u.id=r.user_id LEFT JOIN game_user_preferences p ON p.user_id=u.id
WHERE r.rank<=20 OR r.user_id=? ORDER BY r.rank`

func querySingleLeaderboard(ctx context.Context, tx *sql.Tx, userID, queryNow int64) (FishingLeaderboard, error) {
	rows, err := tx.QueryContext(ctx, singleLeaderboardSQL, userID, queryNow, userID)
	return scanLengthLeaderboard(rows, err, userID, "single", nil)
}

// The schema bounds ordinary lengths at 200 cm and extended lengths at
// 201 cm or more. Read each index in order, filling only the remaining slots
// with ordinary catches. An extended catch also has an ordinary base row.
// Only a participant outside the page needs an exact count of longer catches
// and their place among equal lengths. Keep all 128 digits for comparisons.
const singleLeaderboardSQL = `WITH admins AS (SELECT id FROM users WHERE is_admin=1),
ordinary AS NOT MATERIALIZED (
 SELECT b.user_id,b.size_cm,b.caught_at,b.public_tie_key FROM game_fishing_best b
 WHERE b.user_id NOT IN admins
 AND NOT EXISTS (SELECT 1 FROM game_fishing_best_lengths l WHERE l.user_id=b.user_id)
), extended AS NOT MATERIALIZED (
 SELECT l.user_id,l.length_cm,b.caught_at,b.public_tie_key
 FROM game_fishing_best_lengths l CROSS JOIN game_fishing_best b ON b.user_id=l.user_id
 WHERE l.user_id NOT IN admins
), longest AS MATERIALIZED (
 SELECT * FROM extended
 ORDER BY length(length_cm) DESC,length_cm DESC,caught_at,public_tie_key LIMIT 20
), remaining AS (
 SELECT user_id,CAST(size_cm AS TEXT),caught_at,public_tie_key FROM ordinary
 ORDER BY size_cm DESC,caught_at,public_tie_key LIMIT 20-(SELECT COUNT(*) FROM longest)
), top AS MATERIALIZED (SELECT * FROM longest UNION ALL SELECT * FROM remaining),
places AS (
 SELECT user_id,ROW_NUMBER() OVER(
  ORDER BY length(length_cm) DESC,length_cm DESC,caught_at,public_tie_key) AS rank FROM top
 UNION ALL
 SELECT me.user_id,CASE WHEN mine.user_id IS NOT NULL THEN
   (SELECT COUNT(*) FROM game_fishing_best_lengths l
    WHERE length(l.length_cm)>=length(mine.length_cm) AND l.user_id NOT IN admins
    AND (length(l.length_cm),l.length_cm)>(length(mine.length_cm),mine.length_cm))+
   (SELECT place FROM (
     SELECT user_id,ROW_NUMBER() OVER(ORDER BY caught_at,public_tie_key) AS place FROM extended
     WHERE length(length_cm)=length(mine.length_cm) AND length_cm=mine.length_cm
   ) WHERE user_id=me.user_id)
 ELSE
   (SELECT COUNT(*) FROM game_fishing_best_lengths WHERE user_id NOT IN admins)+
   (SELECT COUNT(*) FROM ordinary WHERE size_cm>me.size_cm)+
   (SELECT place FROM (
     SELECT user_id,ROW_NUMBER() OVER(ORDER BY caught_at,public_tie_key) AS place FROM ordinary
     WHERE size_cm=me.size_cm
   ) WHERE user_id=me.user_id)
 END
 FROM game_fishing_best me LEFT JOIN game_fishing_best_lengths mine ON mine.user_id=me.user_id
 WHERE me.user_id=? AND me.user_id NOT IN admins AND NOT EXISTS(SELECT 1 FROM top WHERE user_id=me.user_id)
), ranked AS (
 SELECT p.user_id,b.species_key,b.size_cm,CASE WHEN l.kind='blue' THEN l.length_cm END AS blue_length,
 CASE WHEN l.kind='milk' THEN l.length_cm END AS milk_length,p.rank
 FROM places p CROSS JOIN game_fishing_best b ON b.user_id=p.user_id LEFT JOIN game_fishing_best_lengths l ON l.user_id=b.user_id)` + projectRankedAnglers

func queryRecentSingleLeaderboard(ctx context.Context, tx *sql.Tx, userID, queryNow int64) (FishingLeaderboard, error) {
	window := queryNow - int64(rankWindow/time.Second)
	rows, err := tx.QueryContext(ctx, recentSingleLeaderboardSQL, queryNow, queryNow, userID)
	return scanLengthLeaderboard(rows, err, userID, "recent_single", &window)
}

// The immutable order projection already contains the length and catch time.
// Use its rowid only within this statement to read each angler's best live
// catch. Look up presentation fields by batch ID after ranking.
const recentSingleLeaderboardSQL = `WITH positions AS (
 SELECT b.user_id,x.batch_id_text,ROW_NUMBER() OVER(ORDER BY length(x.length_cm) DESC,x.length_cm COLLATE BINARY DESC,x.caught_at,b.public_tie_key) AS rank
 FROM game_fishing_best b CROSS JOIN game_fishing_recent_order x ON x.rowid=(SELECT candidate.rowid FROM game_fishing_recent_order candidate
 WHERE candidate.user_id=b.user_id AND candidate.expires_at>?
 ORDER BY length(candidate.length_cm) DESC,candidate.length_cm COLLATE BINARY DESC,
 candidate.caught_at ASC,candidate.batch_id_text ASC,candidate.ordinal ASC LIMIT 1)
 WHERE b.user_id NOT IN (SELECT id FROM users WHERE is_admin=1)
), ranked AS (
 SELECT r.user_id,l.species_key,l.size_cm,l.blue_fat_fish_length_cm AS blue_length,l.milk_crab_length_cm AS milk_length,r.rank
 FROM positions r CROSS JOIN game_fishing_length_facts l ON l.batch_id_text=r.batch_id_text)` + projectRankedAnglers

func scanLengthLeaderboard(rows *sql.Rows, err error, userID int64, board string, window *int64) (FishingLeaderboard, error) {
	if err != nil {
		return FishingLeaderboard{}, classifyDB(err)
	}
	defer rows.Close()
	result := FishingLeaderboard{Board: board, WindowStart: window, Entries: make([]FishingLeaderboardRow, 0, 20)}
	for rows.Next() {
		var identity rankIdentity
		var species string
		var size int
		var blueLength, milkLength *string
		var rank int64
		var public int
		if err = rows.Scan(&identity.UserID, &species, &size, &blueLength, &milkLength, &rank, &public, &identity.Username, &identity.GuildNick, &identity.DiscordID, &identity.Avatar, &identity.GuildAvatar); err != nil {
			return FishingLeaderboard{}, classifyDB(err)
		}
		if !validPresentation(species, size, blueLength, milkLength) {
			return FishingLeaderboard{}, ErrInvariant
		}
		identity.Public = public == 1
		row := FishingLeaderboardRow{Rank: strconv.FormatInt(rank, 10), SpeciesKey: species, SizeCM: size, BlueFatFishLengthCM: blueLength, MilkCrabLengthCM: milkLength, Identity: projectIdentity(identity), IsMe: identity.UserID == userID}
		placeRankRow(&result, row, rank)
	}
	if err = rows.Err(); err != nil {
		return FishingLeaderboard{}, classifyDB(err)
	}
	return result, nil
}

func queryTotalLeaderboard(ctx context.Context, tx *sql.Tx, userID, queryNow int64) (FishingLeaderboard, error) {
	// The ordered aggregate index can stop at twenty. Only a participating
	// caller outside that page needs an exact count of better rows.
	rows, err := tx.QueryContext(ctx, `WITH admins AS (SELECT id FROM users WHERE is_admin=1),
top AS MATERIALIZED (
 SELECT user_id,total_payout,score_achieved_at,public_tie_key FROM game_fishing_rank_aggregates
 WHERE user_id NOT IN admins ORDER BY total_payout DESC,score_achieved_at,public_tie_key LIMIT 20
), ranked AS (
 SELECT user_id,total_payout,ROW_NUMBER() OVER(ORDER BY total_payout DESC,score_achieved_at,public_tie_key) AS rank FROM top
 UNION ALL
 SELECT me.user_id,me.total_payout,
 (SELECT COUNT(*) FROM game_fishing_rank_aggregates b WHERE b.total_payout>me.total_payout AND b.user_id NOT IN admins)+
 (SELECT place FROM (
   SELECT b.user_id,ROW_NUMBER() OVER(ORDER BY b.score_achieved_at,b.public_tie_key) AS place
   FROM game_fishing_rank_aggregates b WHERE b.total_payout=me.total_payout AND b.user_id NOT IN admins
 ) WHERE user_id=me.user_id)
 FROM game_fishing_rank_aggregates me WHERE me.user_id=? AND me.user_id NOT IN admins
 AND NOT EXISTS(SELECT 1 FROM top WHERE user_id=me.user_id))`+projectRankedAnglers, userID, queryNow, userID)
	if err != nil {
		return FishingLeaderboard{}, classifyDB(err)
	}
	defer rows.Close()
	window := queryNow - int64(rankWindow/time.Second)
	result := FishingLeaderboard{Board: "total", WindowStart: &window, Entries: make([]FishingLeaderboardRow, 0, 20)}
	for rows.Next() {
		var identity rankIdentity
		var totalRaw []byte
		var rank int64
		var public int
		if err = rows.Scan(&identity.UserID, &totalRaw, &rank, &public, &identity.Username, &identity.GuildNick, &identity.DiscordID, &identity.Avatar, &identity.GuildAvatar); err != nil {
			return FishingLeaderboard{}, classifyDB(err)
		}
		total, decodeErr := db.DecodeU128(totalRaw)
		if decodeErr != nil {
			return FishingLeaderboard{}, ErrInvariant
		}
		identity.Public = public == 1
		row := FishingLeaderboardRow{Rank: strconv.FormatInt(rank, 10), TotalCredits: formatWideMilli(total.Big()), Identity: projectIdentity(identity), IsMe: identity.UserID == userID}
		placeRankRow(&result, row, rank)
	}
	if err = rows.Err(); err != nil {
		return FishingLeaderboard{}, classifyDB(err)
	}
	return result, nil
}

func placeRankRow(result *FishingLeaderboard, row FishingLeaderboardRow, rank int64) {
	if rank <= 20 {
		result.Entries = append(result.Entries, row)
	} else if row.IsMe {
		copy := row
		result.Me = &copy
	}
}

func projectIdentity(value rankIdentity) Identity {
	if !value.Public {
		return Identity{Kind: "anonymous"}
	}
	display := value.GuildNick
	if display == "" {
		display = value.Username
	}
	display = truncateRunes(display, 128)
	if display == "" {
		return Identity{Kind: "anonymous"}
	}
	var avatar *string
	if safeHTTPS(value.GuildAvatar) {
		copy := value.GuildAvatar
		avatar = &copy
	} else if value.DiscordID != "" && safePathAtom(value.DiscordID) && safePathAtom(value.Avatar) && value.Avatar != "" {
		candidate := "https://cdn.discordapp.com/avatars/" + value.DiscordID + "/" + value.Avatar + ".png"
		avatar = &candidate
	}
	return Identity{Kind: "public", DisplayName: display, AvatarURL: avatar}
}

func truncateRunes(value string, limit int) string {
	if !utf8.ValidString(value) {
		return ""
	}
	value = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, value)
	runes := []rune(strings.TrimSpace(value))
	if len(runes) > limit {
		runes = runes[:limit]
	}
	return string(runes)
}
func safeHTTPS(value string) bool {
	parsed, err := url.Parse(value)
	return err == nil && len(value) <= 2048 && parsed.Scheme == "https" && parsed.User == nil && parsed.Port() == "" && (parsed.Hostname() == "cdn.discordapp.com" || parsed.Hostname() == "media.discordapp.net")
}
func safePathAtom(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for _, r := range value {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || strings.ContainsRune("_-.", r)) {
			return false
		}
	}
	return true
}
