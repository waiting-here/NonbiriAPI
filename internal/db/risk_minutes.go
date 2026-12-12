package db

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
  WHERE epoch=NEW.epoch AND user_id=NEW.user_id AND minute=NEW.minute AND call_kind=NEW.call_kind)
BEGIN
 INSERT INTO risk_audit_gaps(epoch,minute,reason,lost_count) VALUES(NEW.epoch,NEW.minute,'capacity',0)
 ON CONFLICT(epoch,minute,reason) DO NOTHING;
 UPDATE risk_minute_capacity SET notice='pending' WHERE id=1 AND notice='ready';
 SELECT RAISE(IGNORE);
END;
`
