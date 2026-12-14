CREATE TABLE user_foreground_languages (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 lang TEXT NOT NULL CHECK(lang IN ('zh','en')),
 observed_at_ms INTEGER NOT NULL CHECK(typeof(observed_at_ms)='integer' AND observed_at_ms>0)
);
ALTER TABLE game_bluewhale_sessions ADD COLUMN closure_reason TEXT;
DROP INDEX idx_whale_receipts_time;
CREATE INDEX idx_whale_receipts_time ON whale_haven_receipts(created_at);
ALTER TABLE economy_audit_buckets ADD COLUMN platform_in TEXT CHECK(platform_in IS NULL OR (length(platform_in) BETWEEN 1 AND 64 AND platform_in NOT GLOB '*[^0-9]*' AND (platform_in='0' OR substr(platform_in,1,1)<>'0')));
ALTER TABLE economy_audit_buckets ADD COLUMN platform_out TEXT CHECK(platform_out IS NULL OR (length(platform_out) BETWEEN 1 AND 64 AND platform_out NOT GLOB '*[^0-9]*' AND (platform_out='0' OR substr(platform_out,1,1)<>'0')));
UPDATE schema_state SET version=64,release='v1.6.0' WHERE id=1;
