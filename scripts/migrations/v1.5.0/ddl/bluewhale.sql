CREATE TEMP TABLE saved_bidding_rebuild_events AS SELECT * FROM game_bidding_net_rebuild_events;
CREATE TEMP TABLE saved_rank_events AS SELECT * FROM game_rank_events;
DROP TABLE game_rank_events;
CREATE TABLE game_rank_events (
 seq BLOB NOT NULL PRIMARY KEY CHECK(length(seq)=16 AND seq>X'00000000000000000000000000000000'),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 game_key TEXT NOT NULL CHECK(game_key IN ('fishing','linklink','rps','bidding','likes','gwent','steadycatch','blackjack','bluewhale')),
 source_id TEXT NOT NULL CHECK(length(source_id) BETWEEN 1 AND 128 AND source_id NOT GLOB '*[^A-Za-z0-9_:-]*'),
 settled_at INTEGER NOT NULL CHECK(settled_at BETWEEN 0 AND 253399708799),
 loss_sign INTEGER CHECK(loss_sign IS NULL OR loss_sign IN (-1,0,1)),
 loss_mag BLOB CHECK(loss_mag IS NULL OR (length(loss_mag)=16 AND loss_mag<X'80000000000000000000000000000000')),
 positive_profit BLOB NOT NULL CHECK(length(positive_profit)=16),
 charity_expires_at INTEGER CHECK(charity_expires_at IS NULL OR charity_expires_at=settled_at+604800),
 profit_7d_expires_at INTEGER CHECK(profit_7d_expires_at IS NULL OR profit_7d_expires_at=settled_at+604800),
 profit_30d_expires_at INTEGER CHECK(profit_30d_expires_at IS NULL OR profit_30d_expires_at=settled_at+2592000),
 UNIQUE(user_id,game_key,source_id),
 CHECK((loss_sign IS NULL AND loss_mag IS NULL AND charity_expires_at IS NULL) OR
  (loss_sign IS NOT NULL AND loss_mag IS NOT NULL AND charity_expires_at IS NOT NULL AND ((loss_sign=0 AND loss_mag=X'00000000000000000000000000000000') OR (loss_sign<>0 AND loss_mag>X'00000000000000000000000000000000')))),
 CHECK(game_key IN ('bidding','blackjack') OR (positive_profit=X'00000000000000000000000000000000' AND profit_7d_expires_at IS NULL AND profit_30d_expires_at IS NULL))
) STRICT;
CREATE INDEX idx_rank_events_charity_expiry ON game_rank_events(charity_expires_at,user_id,seq) WHERE charity_expires_at IS NOT NULL;
CREATE INDEX idx_rank_events_profit7_expiry ON game_rank_events(profit_7d_expires_at,user_id,game_key,seq) WHERE profit_7d_expires_at IS NOT NULL;
CREATE INDEX idx_rank_events_profit30_expiry ON game_rank_events(profit_30d_expires_at,user_id,game_key,seq) WHERE profit_30d_expires_at IS NOT NULL;
CREATE INDEX idx_rank_events_user ON game_rank_events(user_id,settled_at,seq);
INSERT INTO game_rank_events SELECT * FROM saved_rank_events;
INSERT INTO game_bidding_net_rebuild_events SELECT * FROM saved_bidding_rebuild_events;
DROP TABLE saved_rank_events;
DROP TABLE saved_bidding_rebuild_events;
CREATE TABLE game_bluewhale_sessions (
 id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=25 AND substr(id,1,3)='bw_' AND substr(id,4) NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(id,-1,1) IN ('A','Q','g','w')),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage')),
 seed INTEGER NOT NULL CHECK(seed BETWEEN 0 AND 4294967295),
 status TEXT NOT NULL CHECK(status IN ('playing','completed','returned','failed','abandoned','cancelled')),
 price_milli INTEGER NOT NULL CHECK(price_milli BETWEEN 0 AND 9000000000000000),
 general_paid_milli INTEGER NOT NULL CHECK(general_paid_milli BETWEEN 0 AND price_milli),
 game_paid_milli INTEGER NOT NULL CHECK(game_paid_milli BETWEEN 0 AND price_milli),
 first_reward_milli INTEGER NOT NULL CHECK(first_reward_milli BETWEEN 0 AND 9000000000000000),
 first_clear INTEGER NOT NULL DEFAULT 0 CHECK(first_clear IN (0,1)),
 reward_milli INTEGER NOT NULL DEFAULT 0 CHECK(reward_milli BETWEEN 0 AND first_reward_milli),
 score INTEGER NOT NULL DEFAULT 0 CHECK(score>=0),
 entry_operation_id TEXT,
 terminal_operation_id TEXT,
 ledger_rows_remaining BLOB NOT NULL CHECK(ledger_rows_remaining IN (zeroblob(16),X'00000000000000000000000000000001')),
 last_request_hash BLOB CHECK(last_request_hash IS NULL OR length(last_request_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 terminal_at INTEGER,
 CHECK(general_paid_milli+game_paid_milli=price_milli),
 CHECK((status='playing' AND terminal_at IS NULL AND first_clear=0 AND reward_milli=0 AND score=0)
    OR (status<>'playing' AND terminal_at IS NOT NULL AND terminal_at>=created_at AND ledger_rows_remaining=zeroblob(16))),
 CHECK(first_clear=0 OR status='completed'),
 CHECK(reward_milli=0 OR first_clear=1)
) STRICT;
CREATE UNIQUE INDEX idx_bluewhale_active_user ON game_bluewhale_sessions(user_id) WHERE status='playing';
CREATE INDEX idx_bluewhale_user_history ON game_bluewhale_sessions(user_id,created_at DESC,id DESC);
CREATE INDEX idx_bluewhale_expiry ON game_bluewhale_sessions(expires_at,id) WHERE status='playing';
CREATE INDEX idx_bluewhale_retention ON game_bluewhale_sessions(terminal_at,id) WHERE terminal_at IS NOT NULL;
CREATE TABLE game_bluewhale_bests (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage')),
 score INTEGER NOT NULL CHECK(score>=0),
 achieved_at INTEGER NOT NULL CHECK(achieved_at BETWEEN 0 AND 253402300799),
 PRIMARY KEY(user_id,mode)
) STRICT;
CREATE INDEX idx_bluewhale_rank ON game_bluewhale_bests(mode,score DESC,achieved_at,user_id);
INSERT INTO site_config(key,value,updated_at) VALUES
 ('game_bluewhale_enabled','0',0),('game_bluewhale_price_milli','100000',0),
 ('game_bluewhale_express_first_reward_milli','1000000',0),('game_bluewhale_voyage_first_reward_milli','5000000',0);
