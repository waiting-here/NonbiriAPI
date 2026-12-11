package db

// CreditWalletHistorySchema is shared by fresh databases and the offline upgrade.
// Entry identity and operation sequence, time and kind are immutable. Account deletion
// detaches entries and cascades here. Compaction must delete entries before their header.
const CreditWalletHistorySchema = `CREATE TABLE credit_wallet_history (
 account_id INTEGER NOT NULL REFERENCES credit_accounts(id) ON DELETE CASCADE,
 ledger_seq INTEGER NOT NULL,
 line_no INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 kind TEXT NOT NULL,
 delta_sign INTEGER NOT NULL CHECK(delta_sign IN (-1,1)),
 PRIMARY KEY(account_id,ledger_seq,line_no)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER credit_wallet_history_insert AFTER INSERT ON credit_entries
WHEN NEW.account_id IS NOT NULL AND NEW.account_kind_snapshot='user' AND NEW.delta_sign<>0
BEGIN
 INSERT INTO credit_wallet_history(account_id,ledger_seq,line_no,created_at,kind,delta_sign)
 SELECT NEW.account_id,o.ledger_seq,NEW.line_no,o.created_at,o.kind,NEW.delta_sign
 FROM credit_operations o WHERE o.id=NEW.operation_id;
END;
CREATE TRIGGER credit_wallet_history_delete AFTER DELETE ON credit_entries
WHEN OLD.account_id IS NOT NULL AND OLD.account_kind_snapshot='user' AND OLD.delta_sign<>0
BEGIN
 DELETE FROM credit_wallet_history
 WHERE account_id=OLD.account_id AND ledger_seq=(SELECT ledger_seq FROM credit_operations WHERE id=OLD.operation_id) AND line_no=OLD.line_no;
END;
`
