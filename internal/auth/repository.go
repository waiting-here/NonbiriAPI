package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

var (
	errSessionUnauthorized = errors.New("session unauthorized")
	errSessionForbidden    = errors.New("session forbidden")
	errIdentityConflict    = errors.New("identity conflict")
)

const maxUnixSecond = int64(253402300799)
const sha256HexBytes = sha256.Size * 2

type sessionPrincipal struct {
	language, foregroundLanguage string
	actor                        authz.Actor
	username                     string
	expiresAt                    int64
}

func randomOpaque(bytes int) (string, error) {
	raw := make([]byte, bytes)
	if _, err := rand.Read(raw); err != nil {
		clear(raw)
		return "", err
	}
	out := base64.RawURLEncoding.EncodeToString(raw)
	clear(raw)
	return out, nil
}

func sessionLookupHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func (r *Runtime) createSessionTx(ctx context.Context, tx *sql.Tx, userID int64, credGen string, now int64) (string, int64, bool, error) {
	if userID <= 0 || credGen == "" || now < 0 {
		return "", 0, false, errSessionUnauthorized
	}
	token, err := randomOpaque(32)
	if err != nil {
		return "", 0, false, fmt.Errorf("create session material: %w", err)
	}
	hash := sessionLookupHash(token)
	absolute := now + int64(r.absoluteTTL/time.Second)
	if absolute > maxUnixSecond {
		return "", 0, false, fmt.Errorf("create session: invalid expiry")
	}
	expires := now + int64(r.idleTTL/time.Second)
	if expires > absolute {
		expires = absolute
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id=?`, userID)
	if err != nil {
		return "", 0, false, fmt.Errorf("replace session: %w", err)
	}
	replaced, err := result.RowsAffected()
	if err != nil {
		return "", 0, false, fmt.Errorf("replace session: rows affected: %w", err)
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO sessions(token_hash,user_id,oauth_state,last_seen_at,expires_at,absolute_expires_at,created_at,cred_gen) VALUES(?,?,'',?,?,?,?,?)`, hash, userID, now, expires, absolute, now, credGen); err != nil {
		return "", 0, false, fmt.Errorf("create session: %w", err)
	}
	// Only login sets the browser cookie. The database still checks both
	// deadlines and renews the shorter idle window on active sessions.
	return token, absolute, replaced > 0, nil
}

func (r *Runtime) authenticate(ctx context.Context, rawToken string, kind authz.ActorKind, elevationToken string) (sessionPrincipal, error) {
	if rawToken == "" || len(rawToken) > 4096 {
		return sessionPrincipal{}, errSessionUnauthorized
	}
	hash := sessionLookupHash(rawToken)
	now := r.now().Unix()
	if now < 0 || now > maxUnixSecond {
		return sessionPrincipal{}, fmt.Errorf("authenticate session: invalid time")
	}
	principal, needsWrite, err := r.authenticateSession(ctx, hash, kind, elevationToken, now, false)
	if err != nil || !needsWrite {
		return principal, err
	}
	principal, _, err = r.authenticateSession(ctx, hash, kind, elevationToken, now, true)
	return principal, err
}

// Each phase checks current authority in its own snapshot. A reader result is
// never reused for renewal or cleanup after waiting for the writer.
func (r *Runtime) authenticateSession(ctx context.Context, hash string, kind authz.ActorKind, elevationToken string, now int64, write bool) (principal sessionPrincipal, needsWrite bool, resultErr error) {
	database, operation := r.readDatabase(), "session_read"
	if write {
		database, operation = r.db, "session"
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, database, &sql.TxOptions{ReadOnly: !write}, operation)
	if err != nil {
		return sessionPrincipal{}, false, fmt.Errorf("authenticate session: begin: %w", err)
	}
	defer func() { finish(resultErr) }()
	done := false
	defer func() {
		if !done {
			_ = tx.Rollback()
		}
	}()
	var p sessionPrincipal
	var storedKind int
	var banned int
	var bannedUntil sql.NullInt64
	var absolute int64
	var expires int64
	var lastSeen int64
	err = tx.QueryRowContext(ctx, `SELECT s.user_id,s.cred_gen,s.expires_at,s.absolute_expires_at,s.last_seen_at,u.username,u.is_admin,u.is_banned,u.banned_until,u.lang,COALESCE(f.lang,'') FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN user_foreground_languages f ON f.user_id=u.id WHERE s.token_hash=?`, hash).Scan(&p.actor.UserID, &p.actor.SessionGeneration, &expires, &absolute, &lastSeen, &p.username, &storedKind, &banned, &bannedUntil, &p.language, &p.foregroundLanguage)
	if errors.Is(err, sql.ErrNoRows) {
		return sessionPrincipal{}, false, errSessionUnauthorized
	}
	if err != nil {
		return sessionPrincipal{}, false, fmt.Errorf("authenticate session: read: %w", err)
	}
	expectedAdmin := kind == authz.ActorAdminSession
	if (storedKind == 1) != expectedAdmin {
		return sessionPrincipal{}, false, errSessionForbidden
	}
	if expires <= now || absolute <= now {
		if !write {
			return sessionPrincipal{}, true, nil
		}
		result, deleteErr := tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash=? AND user_id=?`, hash, p.actor.UserID)
		if deleteErr == nil {
			deleted, rowsErr := result.RowsAffected()
			if rowsErr == nil && deleted == 1 {
				if commitErr := tx.Commit(); commitErr == nil {
					finish(nil)
					done = true
					if !expectedAdmin {
						r.notifyUserSessionInvalidated(p.actor.UserID)
					}
				}
			}
		}
		return sessionPrincipal{}, false, errSessionUnauthorized
	}
	if expectedAdmin && p.actor.SessionGeneration != r.adminCredentialGeneration {
		if !write {
			return sessionPrincipal{}, true, nil
		}
		_, _ = tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash=?`, hash)
		if err := tx.Commit(); err == nil {
			done = true
		}
		return sessionPrincipal{}, false, errSessionUnauthorized
	}
	if expectedAdmin && p.username != r.adminUsername {
		if !write {
			return sessionPrincipal{}, true, nil
		}
		_, _ = tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash=?`, hash)
		if err := tx.Commit(); err == nil {
			done = true
		}
		return sessionPrincipal{}, false, errSessionUnauthorized
	}
	if !expectedAdmin && banned == 1 && (!bannedUntil.Valid || bannedUntil.Int64 > now) {
		return sessionPrincipal{}, false, errSessionForbidden
	}
	idle := int64(r.idleTTL / time.Second)
	interval := min(int64(30), max(int64(1), idle/2))
	// Another request may have renewed after this request obtained its time.
	touch := max(now, lastSeen)
	newExpiry := min(touch+idle, absolute)
	configChanged := expires != min(lastSeen+idle, absolute)
	if expires != newExpiry && (touch-lastSeen >= interval || configChanged) {
		if !write {
			return sessionPrincipal{}, true, nil
		}
		result, err := tx.ExecContext(ctx, `UPDATE sessions SET last_seen_at=?,expires_at=? WHERE token_hash=? AND user_id=? AND cred_gen=? AND expires_at=? AND absolute_expires_at=?`, touch, newExpiry, hash, p.actor.UserID, p.actor.SessionGeneration, expires, absolute)
		if err != nil {
			return sessionPrincipal{}, false, fmt.Errorf("authenticate session: touch: %w", err)
		}
		n, err := result.RowsAffected()
		if err != nil || n != 1 {
			return sessionPrincipal{}, false, errSessionUnauthorized
		}
		expires = newExpiry
	}
	if err := tx.Commit(); err != nil {
		return sessionPrincipal{}, false, fmt.Errorf("authenticate session: commit: %w", err)
	}
	done = true
	finish(nil)
	p.actor.Kind = kind
	p.actor.SessionTokenHash = hash
	p.actor.ElevationToken = elevationToken
	p.expiresAt = expires
	return p, false, nil
}

func (r *Runtime) deleteSession(ctx context.Context, rawToken string) (bool, error) {
	if rawToken == "" {
		return false, nil
	}
	result, err := r.db.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash=?`, sessionLookupHash(rawToken))
	if err != nil {
		return false, fmt.Errorf("delete session: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete session: rows affected: %w", err)
	}
	return deleted == 1, nil
}

type userRow struct {
	permissionsRevision                                                  int64
	donationScope, permissionsJSON, permissionLimitsJSON                 string
	id                                                                   int64
	discordID, username, avatar, guildNick, guildAvatarURL, lang         string
	isBanned, gamePublic, charityPublic                                  bool
	bannedUntil, charityUntil                                            sql.NullInt64
	endpointLimit, rpmLimit, concurrencyLimit                            sql.NullInt64
	lightRPMLimit, lightConcurrencyLimit, globalRPMLimit                 sql.NullInt64
	donation                                                             []byte
	manualLevel                                                          sql.NullInt64
	autoLevel                                                            int
	requests, uncached, cacheWrite, cacheRead, output, unknown, revision []byte
	createdAt, updatedAt                                                 int64
}

func readUserRow(ctx context.Context, tx *sql.Tx, userID int64) (userRow, error) {
	var u userRow
	var banned, public, charityPublic int
	err := tx.QueryRowContext(ctx, `SELECT id,discord_id,username,avatar,guild_nick,guild_avatar_url,is_banned,banned_until,charity_suspended_until,endpoint_limit,rpm_limit,concurrency_limit,game_profile_public,donation_credit_mag,level,auto_level,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,lang,created_at,updated_at,charity_profile_public,light_rpm_limit,light_concurrency_limit,global_rpm_limit,COALESCE((SELECT revision FROM steward_permissions WHERE user_id=users.id),0),COALESCE((SELECT permissions FROM steward_permissions WHERE user_id=users.id),''),COALESCE((SELECT limits FROM steward_permissions WHERE user_id=users.id),''),COALESCE((SELECT donation_scope FROM steward_permissions WHERE user_id=users.id),'standard') FROM users WHERE id=? AND is_admin=0`, userID).Scan(&u.id, &u.discordID, &u.username, &u.avatar, &u.guildNick, &u.guildAvatarURL, &banned, &u.bannedUntil, &u.charityUntil, &u.endpointLimit, &u.rpmLimit, &u.concurrencyLimit, &public, &u.donation, &u.manualLevel, &u.autoLevel, &u.requests, &u.uncached, &u.cacheWrite, &u.cacheRead, &u.output, &u.unknown, &u.revision, &u.lang, &u.createdAt, &u.updatedAt, &charityPublic, &u.lightRPMLimit, &u.lightConcurrencyLimit, &u.globalRPMLimit, &u.permissionsRevision, &u.permissionsJSON, &u.permissionLimitsJSON, &u.donationScope)
	if err != nil {
		return userRow{}, err
	}
	u.isBanned = banned == 1
	u.gamePublic = public == 1
	u.charityPublic = charityPublic == 1
	return u, nil
}

func configTx(ctx context.Context, tx *sql.Tx, key string) (string, error) {
	var value string
	err := tx.QueryRowContext(ctx, `SELECT value FROM site_config WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("missing site configuration")
	}
	if err != nil {
		return "", err
	}
	return value, nil
}
func configUintTx(ctx context.Context, tx *sql.Tx, key string, min, max int64) (int64, error) {
	raw, err := configTx(ctx, tx, key)
	if err != nil {
		return 0, err
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < min || v > max {
		return 0, fmt.Errorf("invalid site configuration")
	}
	return v, nil
}

func concurrencyDefaultTx(ctx context.Context, tx *sql.Tx, key string, fallback int64) (int64, error) {
	var value int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT value FROM site_config WHERE key=?), ?)`, key, fallback).Scan(&value); err != nil {
		return 0, err
	}
	if value < 1 || value > db.MaxUserConcurrencyLimit {
		return 0, fmt.Errorf("invalid site concurrency configuration")
	}
	return value, nil
}

func decodeU128(raw []byte) (db.U128, error) { return db.DecodeU128(raw) }
func incrementU128(raw []byte) ([]byte, error) {
	v, err := db.DecodeU128(raw)
	if err != nil {
		return nil, err
	}
	n := v.Big()
	n.Add(n, big.NewInt(1))
	out, err := db.U128FromBig(n)
	if err != nil {
		return nil, err
	}
	return db.EncodeU128(out), nil
}

var errPromotionRequired = errors.New("automatic promotion needs a write transaction")

func promoteLevel(ctx context.Context, tx *sql.Tx, u *userRow, now int64, readOnly bool) error {
	if u.manualLevel.Valid {
		return nil
	}
	donation, err := decodeU128(u.donation)
	if err != nil {
		return err
	}
	var thresholds [5]int64
	for level := 2; level <= 4; level++ {
		threshold, err := configUintTx(ctx, tx, fmt.Sprintf("level_threshold_%d_milli", level), 0, db.MaxMoneyMilli)
		if err != nil {
			return err
		}
		thresholds[level] = threshold
	}
	eligible := authz.AutomaticLevel(u.autoLevel, donation, thresholds)
	if eligible <= u.autoLevel {
		return nil
	}
	if readOnly {
		return errPromotionRequired
	}
	nextRevision, err := incrementU128(u.revision)
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `UPDATE users SET auto_level=?,revision=?,updated_at=? WHERE id=? AND revision=? AND is_admin=0`, eligible, nextRevision, now, u.id, u.revision)
	if err != nil {
		return err
	}
	n, _ := result.RowsAffected()
	if n != 1 {
		return errIdentityConflict
	}
	if err := useractivity.RescheduleTx(ctx, tx, u.id); err != nil {
		return err
	}
	u.autoLevel = eligible
	u.revision = nextRevision
	u.updatedAt = now
	return nil
}

func stringPtr(value string) *string {
	if value == "" {
		return nil
	}
	v := value
	return &v
}
func nullableDecimal(v sql.NullInt64) *string {
	if !v.Valid {
		return nil
	}
	s := strconv.FormatInt(v.Int64, 10)
	return &s
}
func nullableFuture(v sql.NullInt64, now int64) *int64 {
	if !v.Valid || v.Int64 <= now {
		return nil
	}
	n := v.Int64
	return &n
}

func formatMilliPoints(value *big.Int) string {
	if value == nil || value.Sign() == 0 {
		return "0"
	}
	negative := value.Sign() < 0
	abs := new(big.Int).Abs(new(big.Int).Set(value))
	q, rem := new(big.Int), new(big.Int)
	q.QuoRem(abs, big.NewInt(1000), rem)
	out := q.String()
	if rem.Sign() != 0 {
		fraction := fmt.Sprintf("%03d", rem.Int64())
		for len(fraction) > 0 && fraction[len(fraction)-1] == '0' {
			fraction = fraction[:len(fraction)-1]
		}
		out += "." + fraction
	}
	if negative {
		return "-" + out
	}
	return out
}

func (r *Runtime) userEnvelopeTx(ctx context.Context, tx *sql.Tx, userID int64, now int64) (UserEnvelope, error) {
	return loadUserEnvelopeTx(ctx, tx, userID, now, false)
}

func loadUserEnvelopeTx(ctx context.Context, tx *sql.Tx, userID int64, now int64, readOnly bool) (UserEnvelope, error) {
	u, err := readUserRow(ctx, tx, userID)
	if err != nil {
		return UserEnvelope{}, err
	}
	if err := promoteLevel(ctx, tx, &u, now, readOnly); err != nil {
		return UserEnvelope{}, err
	}
	wallet, err := ledger.UserAccount(ctx, tx, userID)
	if err != nil {
		return UserEnvelope{}, err
	}
	gameWallet, err := ledger.UserAssetAccount(ctx, tx, userID, ledger.Game)
	if err != nil {
		return UserEnvelope{}, err
	}
	endpointDefault, err := configUintTx(ctx, tx, "default_endpoint_limit", 0, 10000)
	if err != nil {
		return UserEnvelope{}, err
	}
	concurrencyDefault, err := concurrencyDefaultTx(ctx, tx, "default_concurrency_per_user", db.DefaultUserConcurrencyLimit)
	if err != nil {
		return UserEnvelope{}, err
	}
	lightConcurrencyDefault, err := concurrencyDefaultTx(ctx, tx, "default_light_concurrency_per_user", db.DefaultUserLightConcurrencyLimit)
	if err != nil {
		return UserEnvelope{}, err
	}
	rpmDefault, err := configUintTx(ctx, tx, "default_rpm_per_user", 1, 4096)
	if err != nil {
		return UserEnvelope{}, err
	}
	lightRPMDefault, err := configUintTx(ctx, tx, "default_light_rpm_per_user", 1, db.MaxUserRPMLimit)
	if err != nil {
		return UserEnvelope{}, err
	}
	globalRPMDefault, err := configUintTx(ctx, tx, "global_rpm_per_user", 1, db.MaxUserRPMLimit)
	if err != nil {
		return UserEnvelope{}, err
	}
	values := make([]db.U128, 6)
	for i, raw := range [][]byte{u.requests, u.uncached, u.cacheWrite, u.cacheRead, u.output, u.unknown} {
		values[i], err = decodeU128(raw)
		if err != nil {
			return UserEnvelope{}, err
		}
	}
	prompt := new(big.Int).Add(values[1].Big(), values[2].Big())
	prompt.Add(prompt, values[3].Big())
	effective := u.autoLevel
	if u.manualLevel.Valid {
		effective = int(u.manualLevel.Int64)
	}
	if effective < 1 || effective > 6 {
		return UserEnvelope{}, fmt.Errorf("invalid effective level")
	}
	display, err := configTx(ctx, tx, fmt.Sprintf("level_display_name_%d", effective))
	if err != nil {
		return UserEnvelope{}, err
	}
	if display == "" {
		display = fmt.Sprintf("Lv. %d", effective)
		if effective == 5 {
			display = "见习协管"
		}
	}
	donation, err := decodeU128(u.donation)
	if err != nil {
		return UserEnvelope{}, err
	}
	effectiveLimit := func(value sql.NullInt64, fallback int64) string {
		if value.Valid {
			return strconv.FormatInt(value.Int64, 10)
		}
		return strconv.FormatInt(fallback, 10)
	}
	restrictions, err := readAutomaticRestrictions(ctx, tx, u.id, now, u.lang)
	if err != nil {
		return UserEnvelope{}, err
	}
	permissions, err := authz.DecodeStewardPermissions(effective, u.permissionsRevision, u.permissionsJSON, u.permissionLimitsJSON, u.donationScope)
	if err != nil {
		return UserEnvelope{}, err
	}
	var blocked []string
	if effective == 5 {
		for _, limit := range []struct {
			field, grant, ceiling string
			value                 int64
		}{
			{"endpoint_limit", "users.profile", "users.endpoint_limit_max", endpointDefault},
			{"rpm_limit", "users.limits", "users.rpm_limit_max", rpmDefault},
			{"light_rpm_limit", "users.limits", "users.rpm_limit_max", lightRPMDefault},
			{"global_rpm_limit", "users.limits", "users.rpm_limit_max", globalRPMDefault},
			{"concurrency_limit", "users.limits", "users.concurrency_limit_max", concurrencyDefault},
			{"light_concurrency_limit", "users.limits", "users.concurrency_limit_max", lightConcurrencyDefault},
		} {
			if permissions.Permissions[limit.grant] && !permissions.AllowsUserLimit(limit.ceiling, limit.value) {
				blocked = append(blocked, limit.field)
			}
		}
	}
	return UserEnvelope{User: User{BlockedInheritedLimits: blocked, StewardPermissions: permissions, ID: strconv.FormatInt(u.id, 10), Username: u.username, Avatar: stringPtr(u.avatar), AvatarURL: discordAvatarURL(u.discordID, u.avatar), GuildNick: stringPtr(u.guildNick), GuildAvatarURL: stringPtr(u.guildAvatarURL), Lang: u.lang, IsBanned: u.isBanned && (!u.bannedUntil.Valid || u.bannedUntil.Int64 > now), BannedUntil: nullableFuture(u.bannedUntil, now), CharitySuspendedUntil: nullableFuture(u.charityUntil, now), EndpointLimit: nullableDecimal(u.endpointLimit), EffectiveEndpointLimit: effectiveLimit(u.endpointLimit, endpointDefault), RPMLimit: nullableDecimal(u.rpmLimit), EffectiveRPMLimit: effectiveLimit(u.rpmLimit, rpmDefault), ConcurrencyLimit: nullableDecimal(u.concurrencyLimit), EffectiveConcurrencyLimit: effectiveLimit(u.concurrencyLimit, concurrencyDefault), LightRPMLimit: nullableDecimal(u.lightRPMLimit), EffectiveLightRPMLimit: effectiveLimit(u.lightRPMLimit, lightRPMDefault), LightConcurrencyLimit: nullableDecimal(u.lightConcurrencyLimit), EffectiveLightConcurrencyLimit: effectiveLimit(u.lightConcurrencyLimit, lightConcurrencyDefault), GlobalRPMLimit: nullableDecimal(u.globalRPMLimit), EffectiveGlobalRPMLimit: effectiveLimit(u.globalRPMLimit, globalRPMDefault), Balance: formatMilliPoints(wallet.Balance.Big()), GameBalance: formatMilliPoints(gameWallet.Balance.Big()), DonationCredit: formatMilliPoints(donation.Big()), EffectiveLevel: effective, LevelDisplayName: display, GameProfilePublic: u.gamePublic, CharityProfilePublic: u.charityPublic, AutomaticRestrictions: restrictions, CreatedAt: u.createdAt, UpdatedAt: u.updatedAt, Usage: UsageSummary{TotalRequests: values[0].Decimal(), TotalUncachedInputTokens: values[1].Decimal(), TotalCacheWriteInputTokens: values[2].Decimal(), TotalCacheReadInputTokens: values[3].Decimal(), TotalOutputTokens: values[4].Decimal(), TotalPromptTokens: prompt.String(), TotalCompletionTokens: values[4].Decimal(), TotalUnknownUsageRequests: values[5].Decimal()}}}, nil
}

func (r *Runtime) readUserEnvelope(ctx context.Context, userID int64) (UserEnvelope, error) {
	// The usual profile read takes one consistent snapshot without queuing
	// behind a writer. A promotion must re-read the user and all thresholds
	// after acquiring the writer. Never apply a decision from the read pool.
	envelope, err := r.queryUserEnvelope(ctx, r.readDatabase(), userID)
	if errors.Is(err, errPromotionRequired) {
		return r.queryUserEnvelope(ctx, r.db, userID)
	}
	return envelope, err
}

func (r *Runtime) queryUserEnvelope(ctx context.Context, database *sql.DB, userID int64) (UserEnvelope, error) {
	readOnly := database != r.db
	tx, err := database.BeginTx(ctx, &sql.TxOptions{ReadOnly: readOnly})
	if err != nil {
		return UserEnvelope{}, err
	}
	defer tx.Rollback()
	envelope, err := loadUserEnvelopeTx(ctx, tx, userID, r.now().Unix(), readOnly)
	if err != nil {
		return UserEnvelope{}, err
	}
	if err := tx.Commit(); err != nil {
		return UserEnvelope{}, err
	}
	return envelope, nil
}

func canonicalUserInsert(ctx context.Context, tx *sql.Tx, discordID, username, avatar, guildNick, guildAvatar string, isAdmin bool, now int64) (int64, error) {
	zero := db.EncodeU128(db.U128{})
	revision := db.U128{}
	revision[15] = 1
	var discord any = discordID
	if isAdmin {
		discord = nil
	}
	admin := 0
	if isAdmin {
		admin = 1
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO users(discord_id,username,avatar,guild_nick,guild_avatar_url,is_admin,is_banned,banned_reason,banned_until,auto_banned,charity_suspended_until,endpoint_limit,rpm_limit,concurrency_limit,game_profile_public,donation_credit_mag,level,auto_level,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,lang,created_at,updated_at) VALUES(?,?,?, ?,?, ?,0,'',NULL,0,NULL,NULL,NULL,NULL,0,?,NULL,1,?,?,?,?,?,?,?,'',?,?)`, discord, username, avatar, guildNick, guildAvatar, admin, zero, zero, zero, zero, zero, zero, zero, db.EncodeU128(revision), now, now)
	if err != nil {
		return 0, err
	}
	id, err := result.LastInsertId()
	if err != nil || id <= 0 {
		return 0, fmt.Errorf("invalid user id")
	}
	if !isAdmin {
		if err := useractivity.InitializeTx(ctx, tx, id, now); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func (r *Runtime) findDiscordUser(ctx context.Context, discordID string) (int64, bool, error) {
	var id int64
	err := r.readDatabase().QueryRowContext(ctx, `SELECT id FROM users WHERE discord_id=? AND is_admin=0`, discordID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return id, true, nil
}

func (r *Runtime) refreshExistingSession(ctx context.Context, userID int64, identity DiscordIdentity, membership *discordMembership, recovery bool) (string, int64, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	done := false
	defer func() {
		if !done {
			_ = tx.Rollback()
		}
	}()
	var revision []byte
	var banned int
	var bannedUntil sql.NullInt64
	var language, discordID, gatePolicy string
	err = tx.QueryRowContext(ctx, `SELECT revision,is_banned,banned_until,lang,discord_id,discord_gate_policy FROM users WHERE id=? AND is_admin=0 AND NOT EXISTS(SELECT 1 FROM user_deletion_markers WHERE user_id=users.id)`, userID).Scan(&revision, &banned, &bannedUntil, &language, &discordID, &gatePolicy)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrProviderUnauthorized
	}
	if err != nil {
		return "", 0, err
	}
	if !validDiscordIdentity(identity) || !hmacStringEqual(identity.ID, discordID) {
		return "", 0, ErrInvalidIdentity
	}
	now := r.now().Unix()
	if banned == 1 && (!bannedUntil.Valid || bannedUntil.Int64 > now) {
		return "", 0, &verifiedLoginDenial{discordID: identity.ID}
	}
	var blacklisted bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM discord_blacklist WHERE discord_id=?)`, identity.ID).Scan(&blacklisted); err != nil {
		return "", 0, err
	}
	if blacklisted {
		return "", 0, &verifiedLoginDenial{discordID: identity.ID}
	}
	if err := requireDiscordGateTx(ctx, tx, gatePolicy, membership, recovery); err != nil {
		return "", 0, err
	}
	next, err := incrementU128(revision)
	if err != nil {
		return "", 0, err
	}
	memberSet, guildNick, guildAvatar := 0, "", ""
	if member, known := membership.profile(); known {
		memberSet, guildNick, guildAvatar = 1, member.Nick, member.Avatar
	}
	result, err := tx.ExecContext(ctx, `UPDATE users SET username=?,avatar=?,guild_nick=CASE WHEN ?=1 THEN ? ELSE guild_nick END,guild_avatar_url=CASE WHEN ?=1 THEN ? ELSE guild_avatar_url END,revision=?,updated_at=? WHERE id=? AND revision=? AND is_admin=0`, identity.Username, identity.Avatar, memberSet, guildNick, memberSet, guildAvatar, next, now, userID, revision)
	if err != nil {
		return "", 0, err
	}
	n, _ := result.RowsAffected()
	if n != 1 {
		return "", 0, errIdentityConflict
	}
	generation, err := randomOpaque(32)
	if err != nil {
		return "", 0, err
	}
	token, expiry, replaced, err := r.createSessionTx(ctx, tx, userID, generation, now)
	if err != nil {
		return "", 0, err
	}
	if err := useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: userID, At: now, Kind: useractivity.Login, Fresh: true}); err != nil {
		return "", 0, err
	}
	if err := tx.Commit(); err != nil {
		return "", 0, err
	}
	done = true
	if replaced {
		r.notifyUserSessionInvalidated(userID)
	}
	return token, expiry, nil
}

func (r *Runtime) registerUser(ctx context.Context, identity DiscordIdentity, membership *discordMembership) (int64, string, int64, error) {
	key, err := r.continuity.KeyForDiscord(identity.ID)
	if err != nil {
		return 0, "", 0, ErrProviderUnavailable
	}
	r.mu.Lock()
	gate := r.userLifecycle
	r.mu.Unlock()
	if gate != nil {
		change, err := gate.BeginIdentityChange(ctx, [32]byte(key))
		if err != nil {
			return 0, "", 0, errIdentityConflict
		}
		defer change.Abort()
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, "", 0, err
	}
	done := false
	defer func() {
		if !done {
			_ = tx.Rollback()
		}
	}()
	open, err := configTx(ctx, tx, "registration_open")
	if err != nil {
		return 0, "", 0, ErrProviderUnavailable
	}
	if open == "0" {
		return 0, "", 0, ErrRegistrationPaused
	}
	if open != "1" {
		return 0, "", 0, ErrProviderUnavailable
	}
	if err := requireDiscordGateTx(ctx, tx, db.DiscordGatePolicyRequire, membership, false); err != nil {
		return 0, "", 0, err
	}
	member, _ := membership.profile()
	now := r.now().Unix()
	var blacklisted bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM discord_blacklist WHERE discord_id=?)`, identity.ID).Scan(&blacklisted); err != nil {
		return 0, "", 0, ErrProviderUnavailable
	}
	if blacklisted {
		return 0, "", 0, &verifiedLoginDenial{discordID: identity.ID}
	}
	userID, err := canonicalUserInsert(ctx, tx, identity.ID, identity.Username, identity.Avatar, member.Nick, member.Avatar, false, now)
	if err != nil {
		_ = tx.Rollback()
		done = true
		if winner, ok, lookupErr := r.findDiscordUser(ctx, identity.ID); lookupErr == nil && ok {
			return winner, "", 0, errIdentityConflict
		}
		return 0, "", 0, err
	}
	if err := authz.InitializeRegistration(ctx, tx, userID, now, authz.LedgerWalletRegistrationHook{}); err != nil {
		return 0, "", 0, err
	}
	if _, err := r.continuity.BindUserTx(ctx, tx, userID); err != nil {
		return 0, "", 0, err
	}
	generation, err := randomOpaque(32)
	if err != nil {
		return 0, "", 0, err
	}
	token, expiry, _, err := r.createSessionTx(ctx, tx, userID, generation, now)
	if err != nil {
		return 0, "", 0, err
	}
	if err := useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: userID, At: now, Kind: useractivity.Login, Fresh: true}); err != nil {
		return 0, "", 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, "", 0, err
	}
	done = true
	return userID, token, expiry, nil
}

func (r *Runtime) ensureAdminAndSession(ctx context.Context) (string, int64, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	done := false
	defer func() {
		if !done {
			_ = tx.Rollback()
		}
	}()
	var id int64
	var username string
	var discordID sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT id,username,discord_id FROM users WHERE is_admin=1`).Scan(&id, &username, &discordID)
	now := r.now().Unix()
	if errors.Is(err, sql.ErrNoRows) {
		id, err = canonicalUserInsert(ctx, tx, "", r.adminUsername, "", "", "", true, now)
		if err != nil {
			return "", 0, err
		}
	} else if err != nil {
		return "", 0, err
	} else if username != r.adminUsername || discordID.Valid {
		return "", 0, errIdentityConflict
	}
	if err == nil {
		var wallets, callerKeys int
		if scanErr := tx.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM credit_accounts WHERE user_id=?),(SELECT COUNT(*) FROM caller_keys WHERE user_id=?)`, id, id).Scan(&wallets, &callerKeys); scanErr != nil || wallets != 0 || callerKeys != 0 {
			return "", 0, errIdentityConflict
		}
	}
	token, expiry, _, err := r.createSessionTx(ctx, tx, id, r.adminCredentialGeneration, now)
	if err != nil {
		return "", 0, err
	}
	if err := tx.Commit(); err != nil {
		return "", 0, err
	}
	done = true
	return token, expiry, nil
}
