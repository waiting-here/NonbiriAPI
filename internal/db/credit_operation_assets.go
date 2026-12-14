package db

// CreditOperationAssetsTable records each retained operation once per asset.
// Keeping the immutable sequence first also makes cascading header deletes
// a primary-key lookup, even when no entries remain.
const CreditOperationAssetsTable = `
CREATE TABLE credit_operation_assets (
 ledger_seq INTEGER NOT NULL REFERENCES credit_operations(ledger_seq) ON DELETE CASCADE CHECK(ledger_seq>0),
 asset_type TEXT NOT NULL CHECK(asset_type IN ('general','game','sketch_paper','sketch_brush')),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 kind TEXT NOT NULL,
 PRIMARY KEY(ledger_seq,asset_type)
) STRICT, WITHOUT ROWID;
`

// CreditOperationAssetsSearch is installed after copying the retained
// projection in an offline upgrade. Each index covers its own page scan.
const CreditOperationAssetsSearch = `
CREATE INDEX idx_credit_operation_assets_seq ON credit_operation_assets(asset_type,ledger_seq);
CREATE INDEX idx_credit_operation_assets_time ON credit_operation_assets(asset_type,created_at,ledger_seq);
CREATE INDEX idx_credit_operation_assets_kind_time ON credit_operation_assets(asset_type,kind,created_at,ledger_seq);
CREATE TRIGGER credit_operation_assets_insert AFTER INSERT ON credit_entries
BEGIN
 INSERT INTO credit_operation_assets(ledger_seq,asset_type,created_at,kind)
 SELECT ledger_seq,NEW.asset_type,created_at,kind FROM credit_operations WHERE id=NEW.operation_id
 ON CONFLICT(ledger_seq,asset_type) DO NOTHING;
END;
CREATE TRIGGER credit_operation_assets_delete AFTER DELETE ON credit_entries
WHEN NOT EXISTS(SELECT 1 FROM credit_entries WHERE operation_id=OLD.operation_id AND asset_type=OLD.asset_type)
BEGIN
 DELETE FROM credit_operation_assets
 WHERE ledger_seq=(SELECT ledger_seq FROM credit_operations WHERE id=OLD.operation_id) AND asset_type=OLD.asset_type;
END;
`
