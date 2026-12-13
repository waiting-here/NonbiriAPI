package migration

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/riskaudit/minutestore"
	"github.com/waiting-here/NonbiriAPI/internal/sqliteadapter"
)

// Only the offline converter imports this package. The current database and
// the service require no user-defined SQL function for these observations.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("nbi_upgrade_risk_minute", 12, packRiskMinute)
}

func packRiskMinute(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
	var v minutestore.Values
	for i, p := range [...]*int64{&v.RPMCommitted, &v.RPMReleased, &v.RPMPending, &v.RPMDenied, &v.ConcurrencyDenied, &v.OccupancyMillis, &v.Peak, &v.RPMLimit, &v.ConcurrencyLimit, &v.Coverage, &v.ConfigRevision} {
		n, ok := args[i].(int64)
		if !ok {
			return nil, errors.New("invalid risk observation")
		}
		*p = n
	}
	if args[11] != nil {
		n, ok := args[11].(int64)
		if !ok {
			return nil, errors.New("invalid risk saturation")
		}
		v.SaturationMicrosMillis = &n
	}
	return v.Encode()
}

// Each released key has at most one observation of a given kind. The
// filtered maxima select that row, with a NULL pair for every absent kind.
// Reading the heap once avoids a random seek for each historical summary.
const copyRiskMinutes = `
INSERT INTO risk_audit_minutes(user_id,minute,epoch,total,total_updated_at,self,self_updated_at,charity,charity_updated_at,unclassified,unclassified_updated_at)
SELECT user_id,minute,epoch,
 max(packed) FILTER (WHERE call_kind='total'),max(updated_at) FILTER (WHERE call_kind='total'),
 max(packed) FILTER (WHERE call_kind='self'),max(updated_at) FILTER (WHERE call_kind='self'),
 max(packed) FILTER (WHERE call_kind='charity'),max(updated_at) FILTER (WHERE call_kind='charity'),
 max(packed) FILTER (WHERE call_kind='unclassified'),max(updated_at) FILTER (WHERE call_kind='unclassified')
FROM (
 SELECT user_id,minute,epoch,call_kind,updated_at,
 nbi_upgrade_risk_minute(rpm_committed,rpm_released,rpm_pending,rpm_denied,concurrency_denied,
 occupancy_millis,peak,coalesce(rpm_limit,0),coalesce(concurrency_limit,0),coverage,config_revision,saturation_micros_millis) AS packed
 FROM released_risk_minutes NOT INDEXED
)
GROUP BY user_id,minute,epoch
ORDER BY user_id,minute,epoch;
`

func migrateRiskMinutes(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `
DROP INDEX idx_risk_minutes_user_time;
DROP INDEX idx_risk_minutes_retention;
ALTER TABLE risk_audit_minutes RENAME TO released_risk_minutes;
`+db.RiskMinuteTable); err != nil {
		return err
	}

	// Count independently through the released covering primary-key index.
	var oldGroups, oldObservations, newGroups, newObservations int64
	if err := tx.QueryRowContext(ctx, `SELECT count(*),coalesce(sum(n),0)
 FROM (SELECT count(*) n FROM released_risk_minutes GROUP BY epoch,user_id,minute)`).Scan(&oldGroups, &oldObservations); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, copyRiskMinutes); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT count(*),count(total)+count(self)+count(charity)+count(unclassified)
 FROM risk_audit_minutes`).Scan(&newGroups, &newObservations); err != nil {
		return err
	}
	if oldGroups != newGroups || oldObservations != newObservations {
		return errors.New("risk audit minute or observation count changed during conversion")
	}

	// Install the limit only after the copy. Already retained observations
	// remain available even when the number of distinct groups exceeds it.
	_, err := tx.ExecContext(ctx, "DROP TABLE released_risk_minutes;"+db.RiskMinuteRetentionIndex+db.RiskMinuteCapacitySchema)
	return err
}
