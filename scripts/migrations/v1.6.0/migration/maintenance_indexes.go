package migration

// Release the superseded trees before allocating the new ones. The covering
// history index is still needed for the ordered wallet backfill.
const retireIndexes = `
DROP INDEX idx_credit_accounts_user;
DROP INDEX idx_blackjack_entry_session;
DROP INDEX idx_blackjack_entry_retention;
DROP INDEX idx_checkins_user_day;
DROP INDEX idx_checkins_operation;
DROP INDEX idx_models_user_fullname;
DROP INDEX idx_welfare_claims_user_day;
DROP INDEX idx_dispatch_claims_request;
DROP INDEX idx_request_attempts_log_seq;
DROP INDEX idx_request_attempts_started;
DROP INDEX idx_request_attempts_retention;
DROP INDEX idx_charity_reservations_state;
DROP INDEX idx_credit_operations_created;
DROP INDEX idx_logical_requests_state;
DROP INDEX idx_dispatch_claims_due;
DROP INDEX idx_dispatch_claims_secret;
DROP INDEX idx_credit_operations_source;
DROP INDEX idx_dispatch_service_health_live;
DROP INDEX idx_donation_usage_key_state;
DROP INDEX idx_idempotency_recovery;
DROP INDEX idx_charity_reservations_retention;
DROP INDEX idx_donation_usage_retention;
DROP INDEX idx_credit_entries_history;
`
