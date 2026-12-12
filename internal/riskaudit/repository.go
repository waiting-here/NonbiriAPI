package riskaudit

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

type FinalAuthorizer interface {
	AuthorizeAdmin(context.Context, *sql.Tx, int64) error
	AuthorizeStewardMutation(context.Context, *sql.Tx, int64) error
}

type RepositoryOptions struct {
	ReadDB        *sql.DB
	Now           func() time.Time
	ConfigChanged func(Config)
	FinalAuth     FinalAuthorizer
}
type Repository struct {
	db            *sql.DB
	readDB        *sql.DB
	now           func() time.Time
	configChanged func(Config)
	finalAuth     FinalAuthorizer
	scanSlots     chan struct{}
	scanWake      [2]chan struct{}
	scanSelection sync.Mutex
	claimedScans  map[string]struct{}
}

func NewRepository(database *sql.DB, options RepositoryOptions) (*Repository, error) {
	if database == nil || options.FinalAuth == nil {
		return nil, ErrInvalid
	}
	if options.ReadDB == nil {
		options.ReadDB = database
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	return &Repository{
		db: database, readDB: options.ReadDB, now: options.Now, configChanged: options.ConfigChanged, finalAuth: options.FinalAuth,
		scanSlots: make(chan struct{}, 2), scanWake: [2]chan struct{}{make(chan struct{}, 1), make(chan struct{}, 1)}, claimedScans: make(map[string]struct{}),
	}, nil
}
func (r *Repository) authorize(ctx context.Context, tx *sql.Tx, actor Actor, now int64) error {
	if actor.UserID <= 0 {
		return ErrForbidden
	}
	var err error
	if actor.Admin {
		err = r.finalAuth.AuthorizeAdmin(ctx, tx, actor.UserID)
	} else {
		err = r.finalAuth.AuthorizeStewardMutation(ctx, tx, actor.UserID)
	}
	if err != nil {
		if errors.Is(err, authz.ErrMFARequired) || errors.Is(err, authz.ErrPermissionDenied) {
			return err
		}
		if errors.Is(err, authz.ErrUnauthorized) || errors.Is(err, authz.ErrForbidden) {
			return ErrForbidden
		}
		return ErrUnavailable
	}
	if actor.Admin {
		return nil
	}
	var allowed int
	err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE id=? AND is_admin=0 AND COALESCE(level,auto_level) IN (5,6) AND (is_banned=0 OR (banned_until IS NOT NULL AND banned_until<=?))`, actor.UserID, now).Scan(&allowed)
	if err != nil {
		return ErrUnavailable
	}
	if allowed != 1 {
		return ErrForbidden
	}
	permission := authz.StewardPermissionFromContext(ctx)
	if permission == "" {
		permission = "risk.read"
	}
	return authz.RequireStewardPermission(ctx, tx, actor.UserID, permission)
}
func (r *Repository) begin(ctx context.Context, actor Actor, write bool) (*sql.Tx, error) {
	if r == nil || ctx == nil {
		return nil, ErrInvalid
	}
	database := r.db
	if !write {
		database = r.readDB
	}
	tx, err := database.BeginTx(ctx, &sql.TxOptions{ReadOnly: !write})
	if err != nil {
		return nil, ErrUnavailable
	}
	if err = r.authorize(ctx, tx, actor, r.now().Unix()); err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	return tx, nil
}
func readConfig(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}) (Config, error) {
	var c Config
	err := q.QueryRowContext(ctx, `SELECT threshold_percent,consecutive_minutes,shared_ip_hours,shared_ip_users,revision,updated_at,user_ip_window_hours,user_ip_min_ips FROM risk_audit_config WHERE id=1`).Scan(&c.ThresholdPercent, &c.ConsecutiveMinutes, &c.SharedIPHours, &c.SharedIPUsers, &c.Revision, &c.UpdatedAt, &c.UserIPWindowHours, &c.UserIPMinIPs)
	if err != nil || !c.Valid() {
		return Config{}, ErrUnavailable
	}
	return c, nil
}
func (r *Repository) CurrentConfig(ctx context.Context) (Config, error) {
	if r == nil || ctx == nil {
		return Config{}, ErrInvalid
	}
	return readConfig(ctx, r.readDB)
}
func (r *Repository) GetConfig(ctx context.Context, actor Actor) (Config, error) {
	if ctx == nil {
		return Config{}, ErrInvalid
	}
	ctx = authz.WithStewardPermission(ctx, "risk.config.read")
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return Config{}, err
	}
	defer tx.Rollback()
	return readConfig(ctx, tx)
}
func (r *Repository) UpdateConfig(ctx context.Context, actor Actor, c Config) (Config, error) {
	if ctx == nil || !c.Valid() {
		return Config{}, ErrInvalid
	}
	ctx = authz.WithStewardPermission(ctx, "risk.configure")
	tx, err := r.begin(ctx, actor, true)
	if err != nil {
		return Config{}, err
	}
	defer tx.Rollback()
	old, err := readConfig(ctx, tx)
	if err != nil {
		return Config{}, err
	}
	if c.Revision != old.Revision || old.Revision == 1<<63-1 {
		return Config{}, ErrConflict
	}
	metadata, _ := json.Marshal(c)
	managementlog.ChangedFields(ctx, metadata)
	c.Revision++
	c.UpdatedAt = r.now().Unix()
	_, err = tx.ExecContext(ctx, `UPDATE risk_audit_config SET threshold_percent=?,consecutive_minutes=?,shared_ip_hours=?,shared_ip_users=?,revision=?,updated_at=?,user_ip_window_hours=?,user_ip_min_ips=? WHERE id=1`, c.ThresholdPercent, c.ConsecutiveMinutes, c.SharedIPHours, c.SharedIPUsers, c.Revision, c.UpdatedAt, c.UserIPWindowHours, c.UserIPMinIPs)
	if err != nil || managementlog.Commit(ctx, tx) != nil {
		return Config{}, ErrUnavailable
	}
	if r.configChanged != nil {
		r.configChanged(c)
	}
	return c, nil
}
func nullable(value int) any {
	if value == 0 {
		return nil
	}
	return value
}
func (r *Repository) SaveMinutes(ctx context.Context, minutes []Minute, gaps []Gap) error {
	if r == nil || ctx == nil || len(minutes) > 500 || len(gaps) > 500 {
		return ErrInvalid
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return ErrUnavailable
	}
	defer tx.Rollback()
	var skipped bool
	for _, m := range minutes {
		if m.UserID <= 0 || m.Minute < 0 || m.Minute%60 != 0 || m.Epoch == "" || len(m.Epoch) > 64 || (m.Kind != "total" && !validKind(m.Kind)) || m.RPMCommitted < 0 || m.RPMReleased < 0 || m.RPMPending < 0 || m.RPMDenied < 0 || m.ConcurrencyDenied < 0 || m.OccupancyMillis < 0 || m.Peak < 0 || m.Coverage < 0 || m.ConfigRevision < 1 || m.UpdatedAt < m.Minute || (m.SaturationMicrosMillis != nil && (m.Kind != "total" || *m.SaturationMicrosMillis < 0 || *m.SaturationMicrosMillis > 60000000000)) {
			return ErrInvalid
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO risk_audit_minutes(epoch,user_id,minute,call_kind,rpm_committed,rpm_released,rpm_pending,rpm_denied,concurrency_denied,occupancy_millis,peak,rpm_limit,concurrency_limit,coverage,config_revision,updated_at,saturation_micros_millis)
SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=?)
ON CONFLICT(epoch,user_id,minute,call_kind) DO UPDATE SET rpm_committed=excluded.rpm_committed,rpm_released=excluded.rpm_released,rpm_pending=excluded.rpm_pending,rpm_denied=excluded.rpm_denied,concurrency_denied=excluded.concurrency_denied,occupancy_millis=excluded.occupancy_millis,peak=excluded.peak,rpm_limit=excluded.rpm_limit,concurrency_limit=excluded.concurrency_limit,coverage=excluded.coverage,config_revision=excluded.config_revision,updated_at=excluded.updated_at,saturation_micros_millis=excluded.saturation_micros_millis WHERE excluded.updated_at>=risk_audit_minutes.updated_at`, m.Epoch, m.UserID, m.Minute, m.Kind, m.RPMCommitted, m.RPMReleased, m.RPMPending, m.RPMDenied, m.ConcurrencyDenied, m.OccupancyMillis, m.Peak, nullable(m.RPMLimit), nullable(m.ConcurrencyLimit), m.Coverage, m.ConfigRevision, m.UpdatedAt, m.SaturationMicrosMillis, m.UserID)
		if err != nil {
			return ErrUnavailable
		}
		if n, err := result.RowsAffected(); err != nil {
			return ErrUnavailable
		} else if n == 0 {
			skipped = true
		}
	}
	for _, g := range gaps {
		_, err = tx.ExecContext(ctx, `INSERT INTO risk_audit_gaps(epoch,minute,reason,lost_count) VALUES(?,?,?,?) ON CONFLICT(epoch,minute,reason) DO UPDATE SET lost_count=risk_audit_gaps.lost_count+excluded.lost_count`, g.Epoch, g.Minute, g.Reason, g.LostCount)
		if err != nil {
			return ErrUnavailable
		}
	}
	if skipped && r.reportMinuteCapacity(ctx, tx) != nil {
		return ErrUnavailable
	}
	if tx.Commit() != nil {
		return ErrUnavailable
	}
	return nil
}

// The collector also skips stale observations and deleted users. Only a
// capacity gap sets pending. Keep the AUTOINCREMENT alert insert out of the
// per-observation trigger so normal writes never have to read sqlite_sequence.
func (r *Repository) reportMinuteCapacity(ctx context.Context, tx *sql.Tx) error {
	result, err := tx.ExecContext(ctx, "UPDATE risk_minute_capacity SET notice='sent' WHERE id=1 AND notice='pending'")
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO admin_alerts(kind,message,created_at)
 SELECT 'risk_minute_capacity','The abuse audit reached 5 million minute summaries. Some new summaries were skipped. Requests and billing were unaffected. Recording resumes when cleanup frees space.',?
 WHERE NOT EXISTS(SELECT 1 FROM admin_alerts WHERE kind='risk_minute_capacity' AND resolved=0)`, r.now().Unix())
	return err
}

type CleanupResult struct {
	Processed int
	Deleted   int
	More      bool
}

func (r *Repository) Cleanup(ctx context.Context, now time.Time, limit int) error {
	_, err := r.CleanupBatch(ctx, now, limit)
	return err
}

// CleanupBatch shares one row budget across all ordinary audit retention data.
func (r *Repository) CleanupBatch(ctx context.Context, now time.Time, limit int) (CleanupResult, error) {
	if r == nil || ctx == nil || limit < 1 || limit > 100 {
		return CleanupResult{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cutoff := now.Add(-Retention).Unix()
	var due bool
	if err := r.readDB.QueryRowContext(ctx, `SELECT
EXISTS(SELECT 1 FROM browser_associations WHERE expires_at<=?) OR
EXISTS(SELECT 1 FROM risk_audit_minutes WHERE minute<?) OR
EXISTS(SELECT 1 FROM risk_audit_gaps WHERE minute<?) OR
EXISTS(SELECT 1 FROM risk_client_scans WHERE expires_at<=? OR reason='permission_changed')`, now.Unix(), cutoff, cutoff, now.Unix()).Scan(&due); err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	if !due {
		return CleanupResult{}, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	defer tx.Rollback()
	scans, err := cleanupScansTx(ctx, tx, now.Unix(), limit)
	if err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM risk_audit_minutes WHERE rowid IN (SELECT rowid FROM risk_audit_minutes WHERE minute<? ORDER BY minute LIMIT ?)`, cutoff, limit-scans.Deleted)
	if err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	deleted += int64(scans.Deleted)
	if remaining := int64(limit) - deleted; remaining > 0 {
		result, err = tx.ExecContext(ctx, `DELETE FROM risk_audit_gaps WHERE rowid IN (SELECT rowid FROM risk_audit_gaps WHERE minute<? ORDER BY minute LIMIT ?)`, cutoff, remaining)
		if err != nil {
			return CleanupResult{}, ErrUnavailable
		}
		gapDeleted, err := result.RowsAffected()
		if err != nil {
			return CleanupResult{}, ErrUnavailable
		}
		deleted += gapDeleted
	}
	if remaining := int64(limit) - deleted; remaining > 0 {
		result, err = tx.ExecContext(ctx, `DELETE FROM browser_associations WHERE rowid IN (SELECT rowid FROM browser_associations WHERE expires_at<=? ORDER BY expires_at LIMIT ?)`, now.Unix(), remaining)
		if err != nil {
			return CleanupResult{}, ErrUnavailable
		}
		n, err := result.RowsAffected()
		if err != nil {
			return CleanupResult{}, ErrUnavailable
		}
		deleted += n
	}
	var more bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM risk_audit_minutes WHERE minute<? LIMIT 1) OR EXISTS(SELECT 1 FROM risk_audit_gaps WHERE minute<? LIMIT 1) OR EXISTS(SELECT 1 FROM browser_associations WHERE expires_at<=? LIMIT 1)`, cutoff, cutoff, now.Unix()).Scan(&more); err != nil {
		return CleanupResult{}, ErrUnavailable
	}
	if tx.Commit() != nil {
		return CleanupResult{}, ErrUnavailable
	}
	return CleanupResult{Processed: int(deleted), Deleted: int(deleted), More: more || scans.More}, nil
}

type scanner interface{ Scan(...any) error }

const ruleColumns = `id,name,status,enabled,revision,conditions_json,evidence_note,evidence_url,created_by_role,created_by_user_id,updated_by_role,updated_by_user_id,created_at,updated_at`

func scanRule(row scanner) (Rule, error) {
	var rule Rule
	var raw string
	err := row.Scan(&rule.ID, &rule.Name, &rule.Status, &rule.Enabled, &rule.Revision, &raw, &rule.EvidenceNote, &rule.EvidenceURL, &rule.CreatedByRole, &rule.CreatedByUserID, &rule.UpdatedByRole, &rule.UpdatedByUserID, &rule.CreatedAt, &rule.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Rule{}, ErrNotFound
	}
	if err != nil || len(raw) > 16384 || json.Unmarshal([]byte(raw), &rule.Conditions) != nil || validateRule(rule) != nil {
		return Rule{}, ErrUnavailable
	}
	return rule, nil
}
func rulesTx(ctx context.Context, tx *sql.Tx) ([]Rule, error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+ruleColumns+` FROM risk_client_rules ORDER BY id LIMIT 1001`)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer rows.Close()
	rules := make([]Rule, 0)
	for rows.Next() {
		rule, err := scanRule(rows)
		if err != nil {
			return nil, err
		}
		rules = append(rules, rule)
		if len(rules) > MaxRules {
			return nil, ErrUnavailable
		}
	}
	if rows.Err() != nil {
		return nil, ErrUnavailable
	}
	return rules, nil
}
func (r *Repository) Rules(ctx context.Context, actor Actor) ([]Rule, error) {
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rules, err := rulesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	actions, err := readActions(ctx, tx)
	if err != nil || attachActions(rules, actions) != nil {
		return nil, ErrUnavailable
	}
	return rules, nil
}
func actorFields(actor Actor) (string, any) {
	if actor.Admin {
		return "admin", actor.UserID
	}
	return "level6", actor.UserID
}
func (r *Repository) PutRule(ctx context.Context, actor Actor, rule Rule, create bool) (Rule, error) {
	return r.PutRuleWithAction(ctx, actor, rule, create, ActionMutation{Present: rule.AutoBan != nil, AutoBan: rule.AutoBan})
}

// PutRuleWithAction applies the rule and optional privileged binding in one
// final-authorized transaction. The rule revision is the sole CAS version.
func (r *Repository) PutRuleWithAction(ctx context.Context, actor Actor, rule Rule, create bool, action ActionMutation) (Rule, error) {
	conditions, err := normalizeConditions(rule.Conditions)
	if err != nil {
		return Rule{}, err
	}
	rule.Conditions = conditions
	if validateRule(rule) != nil {
		return Rule{}, ErrInvalid
	}
	if action.Present && action.AutoBan != nil && !action.AutoBan.valid() {
		return Rule{}, ErrInvalid
	}
	if create && action.Present && action.AutoBan == nil {
		return Rule{}, ErrInvalid
	}
	tx, err := r.begin(ctx, actor, true)
	if err != nil {
		return Rule{}, err
	}
	defer tx.Rollback()
	now := r.now().Unix()
	role, user := actorFields(actor)
	if !actor.Admin {
		var level int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(level,auto_level) FROM users WHERE id=?`, actor.UserID).Scan(&level); err != nil {
			return Rule{}, err
		}
		if level == 5 {
			role = "level5"
		}
	}
	if !actor.Admin && action.Present && action.AutoBan != nil && action.AutoBan.Enabled {
		if err := authz.RequireStewardBanBounds(ctx, tx, actor.UserID, action.AutoBan.DurationSeconds); err != nil {
			return Rule{}, err
		}
	}
	conditionsJSON, _ := json.Marshal(rule.Conditions)
	if len(conditionsJSON) > 16384 {
		return Rule{}, ErrInvalid
	}
	if create {
		if rule.ID != "" || rule.Revision != 0 {
			return Rule{}, ErrInvalid
		}
		var count int
		if tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM risk_client_rules`).Scan(&count) != nil {
			return Rule{}, ErrUnavailable
		}
		if count >= MaxRules {
			return Rule{}, ErrConflict
		}
		rule.ID, err = db.GenerateOpaqueID("rsk_")
		if err != nil {
			return Rule{}, ErrUnavailable
		}
		rule.Revision = 1
		_, err = tx.ExecContext(ctx, `INSERT INTO risk_client_rules(`+ruleColumns+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, rule.ID, rule.Name, rule.Status, rule.Enabled, rule.Revision, string(conditionsJSON), rule.EvidenceNote, rule.EvidenceURL, role, user, role, user, now, now)
		if err == nil && action.Present {
			var count int
			if tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM client_rule_auto_bans`).Scan(&count) != nil {
				return Rule{}, ErrUnavailable
			}
			if count >= MaxAutoBanRules {
				return Rule{}, ErrConflict
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO client_rule_auto_bans(rule_id,enabled,duration_seconds,revision,actor_user_id,updated_at) VALUES(?,?,?,?,?,?)`, rule.ID, action.AutoBan.Enabled, action.AutoBan.DurationSeconds, rule.Revision, actor.UserID, now)
		}
	} else {
		if len(rule.ID) != 26 || rule.Revision < 1 || rule.Revision == 1<<63-1 {
			return Rule{}, ErrInvalid
		}
		bound, boundRevision, e := actionForRule(ctx, tx, rule.ID)
		if e != nil {
			return Rule{}, e
		}
		if bound != nil && boundRevision != rule.Revision {
			return Rule{}, ErrConflict
		}
		var result sql.Result
		result, err = tx.ExecContext(ctx, `UPDATE risk_client_rules SET name=?,status=?,enabled=?,revision=revision+1,conditions_json=?,evidence_note=?,evidence_url=?,updated_by_role=?,updated_by_user_id=?,updated_at=? WHERE id=? AND revision=?`, rule.Name, rule.Status, rule.Enabled, string(conditionsJSON), rule.EvidenceNote, rule.EvidenceURL, role, user, now, rule.ID, rule.Revision)
		if err == nil {
			n, _ := result.RowsAffected()
			if n != 1 {
				return Rule{}, ErrConflict
			}
			if bound != nil && action.Present && action.AutoBan == nil {
				_, err = tx.ExecContext(ctx, `DELETE FROM client_rule_auto_bans WHERE rule_id=? AND revision=?`, rule.ID, rule.Revision)
			} else if bound != nil {
				current := bound
				if action.Present {
					current = action.AutoBan
				}
				if !actor.Admin && current.Enabled {
					if err := authz.RequireStewardBanBounds(ctx, tx, actor.UserID, current.DurationSeconds); err != nil {
						return Rule{}, err
					}
				}
				_, err = tx.ExecContext(ctx, `UPDATE client_rule_auto_bans SET enabled=?,duration_seconds=?,revision=?,actor_user_id=?,updated_at=? WHERE rule_id=? AND revision=?`, current.Enabled, current.DurationSeconds, rule.Revision+1, actor.UserID, now, rule.ID, rule.Revision)
			} else if action.Present && action.AutoBan != nil {
				var count int
				if tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM client_rule_auto_bans`).Scan(&count) != nil {
					return Rule{}, ErrUnavailable
				}
				if count >= MaxAutoBanRules {
					return Rule{}, ErrConflict
				}
				_, err = tx.ExecContext(ctx, `INSERT INTO client_rule_auto_bans(rule_id,enabled,duration_seconds,revision,actor_user_id,updated_at) VALUES(?,?,?,?,?,?)`, rule.ID, action.AutoBan.Enabled, action.AutoBan.DurationSeconds, rule.Revision+1, actor.UserID, now)
			}
		}
	}
	if err != nil {
		return Rule{}, ErrUnavailable
	}
	out, err := scanRule(tx.QueryRowContext(ctx, `SELECT `+ruleColumns+` FROM risk_client_rules WHERE id=?`, rule.ID))
	if err != nil {
		return Rule{}, err
	}
	out.AutoBan, _, err = actionForRule(ctx, tx, rule.ID)
	if err != nil {
		return Rule{}, err
	}
	managementlog.SetTarget(ctx, "client_rule", out.ID, out.Name)
	metadata, _ := json.Marshal(out)
	managementlog.ChangedFields(ctx, metadata)
	if managementlog.Commit(ctx, tx) != nil {
		return Rule{}, ErrUnavailable
	}
	return out, nil
}
func (r *Repository) DeleteRule(ctx context.Context, actor Actor, id string, revision int64) error {
	if len(id) != 26 || revision < 1 {
		return ErrInvalid
	}
	tx, err := r.begin(ctx, actor, true)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	bound, boundRevision, err := actionForRule(ctx, tx, id)
	if err != nil {
		return err
	}
	if bound != nil {
		if boundRevision != revision {
			return ErrConflict
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM client_rule_auto_bans WHERE rule_id=? AND revision=?`, id, revision); err != nil {
			return ErrUnavailable
		}
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM risk_client_rules WHERE id=? AND revision=?`, id, revision)
	if err != nil {
		return ErrUnavailable
	}
	n, _ := result.RowsAffected()
	if n != 1 {
		return ErrConflict
	}
	if managementlog.Commit(ctx, tx) != nil {
		return ErrUnavailable
	}
	return nil
}
