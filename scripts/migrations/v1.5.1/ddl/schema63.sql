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
 challenge INTEGER NOT NULL DEFAULT 0 CHECK(challenge BETWEEN 0 AND 10 AND (challenge=0 OR mode IN ('express','voyage','endless'))),
 legacy INTEGER NOT NULL DEFAULT 0 CHECK(legacy IN (0,1) AND (legacy=0 OR (challenge=0 AND mode IN ('express','voyage')))),
 segment INTEGER NOT NULL DEFAULT 0 CHECK(segment>=0),
 endless_reward_milli INTEGER NOT NULL DEFAULT 0 CHECK(endless_reward_milli BETWEEN 0 AND 9000000000000000),
 elapsed_centis INTEGER NOT NULL DEFAULT 0 CHECK(elapsed_centis>=0),
 standard_result TEXT CHECK(standard_result IS NULL OR (mode='endless' AND json_valid(standard_result) AND json_type(standard_result)='object')),
 rank_mark TEXT CHECK(rank_mark IS NULL OR (json_valid(rank_mark) AND json_type(rank_mark)='object')),
 personal_best INTEGER NOT NULL DEFAULT 0 CHECK(personal_best IN (0,1)),
 checkpoint_hash BLOB CHECK(checkpoint_hash IS NULL OR length(checkpoint_hash)=32),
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
 ledger_rows_remaining BLOB NOT NULL CHECK(ledger_rows_remaining IN (zeroblob(16),X'00000000000000000000000000000001',X'00000000000000000000000000000002',X'00000000000000000000000000000003')),
 last_request_hash BLOB CHECK(last_request_hash IS NULL OR length(last_request_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 terminal_at INTEGER,
 CHECK(general_paid_milli+game_paid_milli=price_milli),
 CHECK((status='playing' AND terminal_at IS NULL AND rank_seq=0 AND (sealed_snapshot IS NULL OR (segment>0 AND resumed_at IS NOT NULL)) AND sealed_at IS NULL)
    OR (status='sealed' AND legacy=0 AND terminal_at IS NULL AND rank_seq=0 AND sealed_snapshot IS NOT NULL AND sealed_at IS NOT NULL AND sealed_at>=created_at)
    OR (status NOT IN ('playing','sealed') AND terminal_at IS NOT NULL AND terminal_at>=created_at AND ledger_rows_remaining=zeroblob(16) AND sealed_snapshot IS NULL AND (status NOT IN ('abandoned','cancelled') OR rank_seq=0))),
 CHECK(first_clear=0 OR status='completed' OR mode IN ('bossrush','endless') OR (mode='voyage' AND status='playing')),
 CHECK(reward_milli=0 OR first_clear=1)
) STRICT;
INSERT INTO game_bluewhale_sessions(id,user_id,mode,legacy,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,elapsed_seconds,rank_seq,entry_operation_id,terminal_operation_id,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at)
 SELECT id,user_id,mode,1,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,0,0,entry_operation_id,terminal_operation_id,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at
 FROM saved_bluewhale_sessions;
DROP TABLE saved_bluewhale_sessions;
CREATE UNIQUE INDEX idx_bluewhale_active_user ON game_bluewhale_sessions(user_id) WHERE status='playing';
CREATE UNIQUE INDEX idx_bluewhale_sealed_user ON game_bluewhale_sessions(user_id,CASE WHEN mode='endless' THEN 'voyage' ELSE mode END) WHERE status='sealed';
CREATE UNIQUE INDEX idx_bluewhale_rank_seq ON game_bluewhale_sessions(rank_seq) WHERE rank_seq>0;
CREATE INDEX idx_bluewhale_user_history ON game_bluewhale_sessions(user_id,created_at DESC,id DESC);
CREATE INDEX idx_bluewhale_recent ON game_bluewhale_sessions(user_id,terminal_at DESC) WHERE terminal_at IS NOT NULL;
CREATE INDEX idx_bluewhale_expiry ON game_bluewhale_sessions(expires_at,id) WHERE status='playing';
CREATE INDEX idx_bluewhale_retention ON game_bluewhale_sessions(terminal_at,id) WHERE terminal_at IS NOT NULL;
CREATE TABLE game_bluewhale_bests (
 rank_seq INTEGER PRIMARY KEY AUTOINCREMENT CHECK(rank_seq>0),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_id TEXT NOT NULL CHECK(length(session_id)=25),
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage','endless','bossrush','escort')),
 lane INTEGER NOT NULL CHECK(lane BETWEEN -1 AND 10),
 neg_challenge INTEGER NOT NULL CHECK(neg_challenge BETWEEN -10 AND 0),
 neg_progress INTEGER NOT NULL CHECK(neg_progress<0),
 overloads INTEGER NOT NULL CHECK(overloads>=0),
 loss_tenths INTEGER NOT NULL CHECK(loss_tenths>=0),
 elapsed_centis INTEGER NOT NULL CHECK(elapsed_centis>=0),
 neg_score INTEGER NOT NULL CHECK(neg_score<=0),
 build TEXT NOT NULL CHECK(build IN ('','salvo','circuit','wake')),
 live INTEGER NOT NULL CHECK(live IN (0,1)),
 previous INTEGER NOT NULL CHECK(previous>=-1 AND previous<achieved_at),
 achieved_at INTEGER NOT NULL CHECK(achieved_at BETWEEN 0 AND 253402300799),
 recent INTEGER NOT NULL DEFAULT 1 CHECK(recent IN (0,1)),
 CHECK(lane=-1 OR (lane=-neg_challenge AND mode IN ('express','voyage','endless'))),
 CHECK(live=0 OR mode IN ('endless','bossrush'))
) STRICT;
CREATE INDEX idx_bluewhale_mine ON game_bluewhale_bests(user_id,mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,rank_seq);
CREATE INDEX idx_bluewhale_live ON game_bluewhale_bests(session_id,user_id) WHERE live=1;
CREATE INDEX idx_bluewhale_lifetime ON game_bluewhale_bests(mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,rank_seq,user_id) WHERE previous=-1;
CREATE INDEX idx_bluewhale_rolling ON game_bluewhale_bests(mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,rank_seq,previous,achieved_at,user_id) WHERE recent=1;
CREATE INDEX idx_bluewhale_expiring ON game_bluewhale_bests(achieved_at) WHERE recent=1;
INSERT INTO site_config(key,value,updated_at) VALUES
 ('game_bluewhale_express_first_reward_a1_milli','200000',0),
 ('game_bluewhale_express_first_reward_a4_milli','600000',0),
 ('game_bluewhale_express_first_reward_a8_milli','1000000',0),
 ('game_bluewhale_voyage_first_reward_a1_milli','1000000',0),
 ('game_bluewhale_voyage_first_reward_a4_milli','3000000',0),
 ('game_bluewhale_voyage_first_reward_a8_milli','5000000',0),
 ('game_bluewhale_endless_first_reward_milli','1000000',0),
 ('game_bluewhale_endless_first_reward_a1_milli','200000',0),
 ('game_bluewhale_endless_first_reward_a4_milli','600000',0),
 ('game_bluewhale_endless_first_reward_a8_milli','1000000',0),
 ('game_bluewhale_bossrush_first_reward_milli','500000',0),
 ('game_bluewhale_escort_first_reward_milli','1500000',0);
