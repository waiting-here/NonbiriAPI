package db

// RiskMinuteTable groups observations from the same process, account and
// minute. Each non-NULL payload has 12 bounded unsigned integers (see
// riskaudit/minutestore) and its own clock. A category can precede its total.
const RiskMinuteTable = `
CREATE TABLE risk_audit_minutes (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 minute INTEGER NOT NULL CHECK(minute>=0 AND minute%60=0),
 epoch TEXT NOT NULL CHECK(length(epoch) BETWEEN 1 AND 64),
 total BLOB CHECK(length(total) BETWEEN 12 AND 105),
 total_updated_at INTEGER CHECK(total_updated_at>=minute),
 self BLOB CHECK(length(self) BETWEEN 12 AND 105),
 self_updated_at INTEGER CHECK(self_updated_at>=minute),
 charity BLOB CHECK(length(charity) BETWEEN 12 AND 105),
 charity_updated_at INTEGER CHECK(charity_updated_at>=minute),
 unclassified BLOB CHECK(length(unclassified) BETWEEN 12 AND 105),
 unclassified_updated_at INTEGER CHECK(unclassified_updated_at>=minute),
 PRIMARY KEY(user_id,minute,epoch),
 CHECK((total IS NULL)=(total_updated_at IS NULL)),
 CHECK((self IS NULL)=(self_updated_at IS NULL)),
 CHECK((charity IS NULL)=(charity_updated_at IS NULL)),
 CHECK((unclassified IS NULL)=(unclassified_updated_at IS NULL)),
 CHECK(total IS NOT NULL OR self IS NOT NULL OR charity IS NOT NULL OR unclassified IS NOT NULL)
) STRICT, WITHOUT ROWID;
`

// RiskMinuteRetentionIndex also covers window scans for distinct users.
const RiskMinuteRetentionIndex = `
CREATE INDEX idx_risk_minutes_retention ON risk_audit_minutes(minute,user_id);
`

// RiskMinuteCapacitySchema counts existing buckets once, on a fresh database
// or in the offline upgrade. An old database may already be above the cap.
// Retention and account deletion make space without evicting recent evidence.
//
// SaveMinutes upserts each observation. Only a new key needs a slot. One
// missing summary may be retried and can cover many calls, so mark a gap
// without adding an invented loss count. Acknowledging the alert silences
// this full period until deletion brings usage below the limit.
const RiskMinuteCapacitySchema = `
CREATE TABLE risk_minute_capacity (
 id INTEGER PRIMARY KEY CHECK(id=1),
 rows_used INTEGER NOT NULL CHECK(rows_used>=0),
 notice TEXT NOT NULL DEFAULT 'ready' CHECK(notice IN ('ready','pending','sent'))
) STRICT;
INSERT INTO risk_minute_capacity(id,rows_used) SELECT 1,COUNT(*) FROM risk_audit_minutes;
CREATE TRIGGER risk_minute_insert AFTER INSERT ON risk_audit_minutes
BEGIN
 UPDATE risk_minute_capacity SET rows_used=rows_used+1 WHERE id=1;
END;
CREATE TRIGGER risk_minute_delete AFTER DELETE ON risk_audit_minutes
BEGIN
 UPDATE risk_minute_capacity SET rows_used=rows_used-1,
  notice=CASE WHEN rows_used>5000000 THEN notice ELSE 'ready' END WHERE id=1;
END;
CREATE TRIGGER risk_minute_full BEFORE INSERT ON risk_audit_minutes
WHEN (SELECT rows_used FROM risk_minute_capacity WHERE id=1)>=5000000
 AND NOT EXISTS(SELECT 1 FROM risk_audit_minutes
  WHERE user_id=NEW.user_id AND minute=NEW.minute AND epoch=NEW.epoch)
BEGIN
 INSERT INTO risk_audit_gaps(epoch,minute,reason,lost_count) VALUES(NEW.epoch,NEW.minute,'capacity',0)
 ON CONFLICT(epoch,minute,reason) DO NOTHING;
 UPDATE risk_minute_capacity SET notice='pending' WHERE id=1 AND notice='ready';
 SELECT RAISE(IGNORE);
END;
`
