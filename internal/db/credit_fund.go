package db

// CreditFundSchema keeps one running total instead of a row for every API
// call. A campaign keeps its funding choice even while disabled or exhausted.
const CreditFundSchema = `
CREATE INDEX idx_reward_claims_work ON reward_claims(id) WHERE status='pending';
CREATE INDEX idx_reward_claims_progress ON reward_claims(campaign_id,status) WHERE status='pending' OR status='failed';
CREATE TABLE credit_fund (
 id INTEGER PRIMARY KEY CHECK(id=1),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 retain_bp INTEGER NOT NULL DEFAULT 0 CHECK(retain_bp BETWEEN 0 AND 10000),
 cap_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(cap_milli)=16),
 pool_id TEXT UNIQUE CHECK(length(pool_id)=26 AND substr(pool_id,1,4)='pol_'),
 account_id INTEGER UNIQUE REFERENCES credit_accounts(id) ON DELETE RESTRICT,
 pending_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(pending_milli)=16),
 pending_penalty_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(pending_penalty_milli)=16),
 pending_since INTEGER NOT NULL DEFAULT 0 CHECK(pending_since BETWEEN 0 AND 253402300799),
 pending_count INTEGER NOT NULL DEFAULT 0 CHECK(pending_count>=0),
 remainder INTEGER NOT NULL DEFAULT 0 CHECK(remainder BETWEEN 0 AND 9999),
 retained_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(retained_milli)=16),
 penalty_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(penalty_milli)=16),
 retired_milli BLOB NOT NULL DEFAULT (zeroblob(16)) CHECK(length(retired_milli)=16),
 settled_at INTEGER NOT NULL DEFAULT 0 CHECK(settled_at BETWEEN 0 AND 253402300799),
 CHECK((account_id IS NULL)=(pool_id IS NULL)),
 CHECK((pending_milli=zeroblob(16) AND pending_penalty_milli=zeroblob(16))=(pending_count=0))
) STRICT;
INSERT INTO credit_fund(id) VALUES(1);
CREATE TABLE credit_fund_allocations (
 campaign_id TEXT NOT NULL PRIMARY KEY REFERENCES reward_campaigns(id) ON DELETE RESTRICT,
 remaining_milli BLOB NOT NULL CHECK(length(remaining_milli)=16),
 ends_at INTEGER,
 updated_at INTEGER NOT NULL CHECK(updated_at BETWEEN 0 AND 253402300799)
) STRICT, WITHOUT ROWID;
CREATE INDEX credit_fund_by_end ON credit_fund_allocations(ends_at,campaign_id)
 WHERE remaining_milli>x'00000000000000000000000000000000';
`
