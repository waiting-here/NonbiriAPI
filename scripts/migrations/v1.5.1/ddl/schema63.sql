ALTER TABLE game_rank_counters ADD COLUMN bluewhale_rank_seq INTEGER NOT NULL DEFAULT 0 CHECK(bluewhale_rank_seq>=0);
CREATE TEMP TABLE saved_bluewhale_sessions AS
 SELECT id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,entry_operation_id,terminal_operation_id,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at
 FROM game_bluewhale_sessions;
DROP TABLE game_bluewhale_bests;
DROP TABLE game_bluewhale_sessions;
CREATE TABLE game_bluewhale_sessions (
 id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=25 AND substr(id,1,3)='bw_' AND substr(id,4) NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(id,-1,1) IN ('A','Q','g','w')),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage','endless','bossrush','escort')),
 seed INTEGER NOT NULL CHECK(seed BETWEEN 0 AND 4294967295),
 status TEXT NOT NULL CHECK(status IN ('playing','sealed','completed','returned','failed','abandoned','cancelled')),
 price_milli INTEGER NOT NULL CHECK(price_milli BETWEEN 0 AND 9000000000000000),
 general_paid_milli INTEGER NOT NULL CHECK(general_paid_milli BETWEEN 0 AND price_milli),
 game_paid_milli INTEGER NOT NULL CHECK(game_paid_milli BETWEEN 0 AND price_milli),
 first_reward_milli INTEGER NOT NULL CHECK(first_reward_milli BETWEEN 0 AND 9000000000000000),
 first_clear INTEGER NOT NULL DEFAULT 0 CHECK(first_clear IN (0,1)),
 reward_milli INTEGER NOT NULL DEFAULT 0 CHECK(reward_milli BETWEEN 0 AND first_reward_milli),
 score INTEGER NOT NULL DEFAULT 0 CHECK(score>=0),
 elapsed_seconds INTEGER NOT NULL DEFAULT 0 CHECK(elapsed_seconds>=0),
 rank_seq INTEGER NOT NULL DEFAULT 0 CHECK(rank_seq>=0),
 sealed_snapshot TEXT CHECK(sealed_snapshot IS NULL OR (length(CAST(sealed_snapshot AS BLOB))<=524288 AND json_valid(sealed_snapshot) AND json_type(sealed_snapshot)='object')),
 sealed_at INTEGER CHECK(sealed_at IS NULL OR sealed_at BETWEEN 0 AND 253402300799),
 resumed_at INTEGER CHECK(resumed_at IS NULL OR resumed_at BETWEEN 0 AND 253402300799),
 entry_operation_id TEXT,
 terminal_operation_id TEXT,
 ledger_rows_remaining BLOB NOT NULL CHECK(ledger_rows_remaining IN (zeroblob(16),X'00000000000000000000000000000001')),
 last_request_hash BLOB CHECK(last_request_hash IS NULL OR length(last_request_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 terminal_at INTEGER,
 CHECK(general_paid_milli+game_paid_milli=price_milli),
 CHECK((status='playing' AND terminal_at IS NULL AND rank_seq=0 AND first_clear=0 AND reward_milli=0 AND (sealed_snapshot IS NULL OR (mode='endless' AND resumed_at IS NOT NULL)) AND sealed_at IS NULL) OR (status='sealed' AND mode='endless' AND terminal_at IS NULL AND rank_seq=0 AND first_clear=0 AND reward_milli=0 AND sealed_snapshot IS NOT NULL AND sealed_at IS NOT NULL AND sealed_at>=created_at) OR (status NOT IN ('playing','sealed') AND terminal_at IS NOT NULL AND terminal_at>=created_at AND ledger_rows_remaining=zeroblob(16) AND sealed_snapshot IS NULL AND ((status IN ('abandoned','cancelled') AND rank_seq=0) OR status IN ('completed','returned','failed')))),
 CHECK(first_clear=0 OR status='completed'),
 CHECK(reward_milli=0 OR first_clear=1)
) STRICT;
INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,elapsed_seconds,rank_seq,entry_operation_id,terminal_operation_id,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at)
 SELECT id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,0,0,entry_operation_id,terminal_operation_id,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at
 FROM saved_bluewhale_sessions;
DROP TABLE saved_bluewhale_sessions;
CREATE UNIQUE INDEX idx_bluewhale_active_user ON game_bluewhale_sessions(user_id) WHERE status='playing';
CREATE UNIQUE INDEX idx_bluewhale_sealed_user ON game_bluewhale_sessions(user_id) WHERE status='sealed';
CREATE UNIQUE INDEX idx_bluewhale_rank_seq ON game_bluewhale_sessions(rank_seq) WHERE rank_seq>0;
CREATE INDEX idx_bluewhale_ranked_window ON game_bluewhale_sessions(mode,terminal_at,status,user_id,elapsed_seconds,score,rank_seq) WHERE rank_seq>0;
CREATE INDEX idx_bluewhale_user_history ON game_bluewhale_sessions(user_id,created_at DESC,id DESC);
CREATE INDEX idx_bluewhale_expiry ON game_bluewhale_sessions(expires_at,id) WHERE status='playing';
CREATE INDEX idx_bluewhale_retention ON game_bluewhale_sessions(terminal_at,id) WHERE terminal_at IS NOT NULL;
CREATE TABLE game_bluewhale_bests (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage','endless','bossrush','escort')),
 board TEXT NOT NULL CHECK(board IN ('speedrun','score')),
 score INTEGER NOT NULL CHECK(score>=0),
 elapsed_seconds INTEGER NOT NULL CHECK(elapsed_seconds>=0),
 achieved_at INTEGER NOT NULL CHECK(achieved_at BETWEEN 0 AND 253402300799),
 rank_seq INTEGER NOT NULL CHECK(rank_seq>0),
 PRIMARY KEY(user_id,mode,board)
) STRICT;
CREATE INDEX idx_bluewhale_speedrun_rank ON game_bluewhale_bests(mode,elapsed_seconds,score DESC,rank_seq,user_id) WHERE board='speedrun';
CREATE INDEX idx_bluewhale_score_rank ON game_bluewhale_bests(mode,score DESC,rank_seq,user_id) WHERE board='score';
