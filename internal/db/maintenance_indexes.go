package db

// MaintenanceIndexes is installed on fresh databases and after the last
// conversion that needs the released indexes. Recovery queues exclude terminal
// history. Retention uses the rowid already present in each time index.
const MaintenanceIndexes = `
CREATE UNIQUE INDEX idx_credit_accounts_user ON credit_accounts(user_id,asset_type) WHERE user_id IS NOT NULL;
CREATE INDEX idx_blackjack_entry_session ON game_blackjack_entries(session_id,seat_no,ordinal) WHERE session_id IS NOT NULL;
CREATE INDEX idx_blackjack_entry_retention ON game_blackjack_entries(resolved_at,ordinal,id) WHERE state='released' AND session_id IS NULL;
CREATE INDEX idx_fishing_best_outcome ON game_fishing_best(batch_id,ordinal) WHERE batch_id IS NOT NULL;
CREATE INDEX idx_charity_dispatch_personal_model ON charity_dispatch_receipts(personal_model_id) WHERE personal_model_id IS NOT NULL;
CREATE INDEX idx_logical_requests_retention ON logical_requests(terminal_at) WHERE state='terminal';
CREATE INDEX idx_logical_requests_state ON logical_requests(created_at,id,state) WHERE state IN ('accepted','running');
CREATE INDEX idx_dispatch_claims_due ON dispatch_claims(claim_now,id,state) WHERE state IN ('claimed','dispatched');
CREATE INDEX idx_dispatch_claims_secret ON dispatch_claims(secret_ref_id) WHERE secret_ref_id IS NOT NULL;
CREATE INDEX idx_credit_operations_source ON credit_operations(source_type,source_id);
CREATE INDEX idx_dispatch_service_health_live ON dispatch_service_health(health_id) WHERE health_id IS NOT NULL;
CREATE INDEX idx_donation_usage_key_state ON donation_usage_reservations(donation_key_id,claim_id) WHERE state='reserved';
CREATE INDEX idx_idempotency_recovery ON idempotency_records(state,expires_at);
CREATE INDEX idx_charity_reservations_retention ON charity_reservations(finalized_at) WHERE state IN ('committed','released');
CREATE INDEX idx_donation_usage_retention ON donation_usage_reservations(finalized_at) WHERE state IN ('committed','released');
CREATE INDEX idx_dispatch_claims_donation ON dispatch_claims(donation_key_id) WHERE donation_key_id IS NOT NULL;
CREATE INDEX idx_ai_clears_operation ON game_ai_clears(operation_id) WHERE operation_id IS NOT NULL;
`
