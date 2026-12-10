CREATE TABLE user_foreground_languages (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 lang TEXT NOT NULL CHECK(lang IN ('zh','en')),
 observed_at_ms INTEGER NOT NULL CHECK(typeof(observed_at_ms)='integer' AND observed_at_ms>0)
);
ALTER TABLE game_bluewhale_sessions ADD COLUMN cancellation_reason TEXT;
UPDATE schema_state SET version=64,release='v1.5.2' WHERE id=1;
