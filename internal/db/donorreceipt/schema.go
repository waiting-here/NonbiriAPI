// Package donorreceipt stores the cursor for each attempt charged to a
// donated key. The same ordering is used when earlier attempts settle late.
package donorreceipt

// OrderKey is a one-byte length followed by the significant big-endian
// bytes. Its SQLite BLOB ordering is the full unsigned 128-bit ordering.
// Zero is the single byte 0. A prefix fixes the order at 255/256, etc.
func OrderKey(value [16]byte) []byte {
	first := 0
	for first < len(value) && value[first] == 0 {
		first++
	}
	n := len(value) - first
	key := make([]byte, n+1)
	key[0] = byte(n)
	copy(key[1:], value[first:])
	return key
}

// Table stores each cursor once. Virtual columns expose its fixed width
// for comparisons with the key's live counters and service health records.
// Padding happens in the query, never in the table or the ordered index.
const Table = `
CREATE TABLE donation_usage_reservations (
  receipt_row INTEGER PRIMARY KEY,
  claim_id TEXT NOT NULL CHECK(
    length(claim_id)=26
    AND substr(claim_id,1,4)='clm_'
    AND substr(claim_id,5) NOT GLOB '*[^A-Za-z0-9_-]*'
    AND substr(claim_id,-1,1) IN ('A','Q','g','w')
  ),
  donation_key_id INTEGER REFERENCES donation_keys(id) ON DELETE SET NULL,
  generation_key BLOB NOT NULL CHECK(
    typeof(generation_key)='blob' AND
    length(generation_key) BETWEEN 1 AND 17 AND
    hex(substr(generation_key,1,1))=printf('%02X',length(generation_key)-1) AND
    substr(generation_key,2,1)<>x'00'
  ),
  streak_generation BLOB GENERATED ALWAYS AS (CAST(zeroblob(17-length(generation_key)) || substr(generation_key,2) AS BLOB)) VIRTUAL,
  sequence_key BLOB NOT NULL CHECK(
    typeof(sequence_key)='blob' AND
    length(sequence_key) BETWEEN 1 AND 17 AND
    hex(substr(sequence_key,1,1))=printf('%02X',length(sequence_key)-1) AND
    substr(sequence_key,2,1)<>x'00'
  ),
  claim_seq BLOB GENERATED ALWAYS AS (CAST(zeroblob(17-length(sequence_key)) || substr(sequence_key,2) AS BLOB)) VIRTUAL,
  price_reserved_milli INTEGER NOT NULL CHECK(price_reserved_milli BETWEEN 0 AND 9000000000000000),
  price_actual_milli INTEGER CHECK(price_actual_milli IS NULL OR price_actual_milli BETWEEN 0 AND 9000000000000000),
  reward_actual_milli INTEGER CHECK(reward_actual_milli IS NULL OR reward_actual_milli BETWEEN 0 AND 9000000000000000),
  calls_reserved INTEGER NOT NULL CHECK(calls_reserved IN (0,1)),
  calls_actual INTEGER CHECK(calls_actual IS NULL OR calls_actual IN (0,1)),
  tokens_reserved INTEGER NOT NULL CHECK(tokens_reserved BETWEEN 0 AND 9223372036854775807),
  tokens_actual INTEGER CHECK(tokens_actual IS NULL OR tokens_actual BETWEEN 0 AND 9223372036854775807),
  protocol_success INTEGER CHECK(protocol_success IS NULL OR protocol_success IN (0,1)),
  usage_unknown INTEGER CHECK(usage_unknown IS NULL OR usage_unknown IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('reserved','committed','released')),
  created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
  finalized_at INTEGER CHECK(finalized_at IS NULL OR finalized_at BETWEEN 0 AND 253402300799),
  input_tokens_reserved INTEGER CHECK(input_tokens_reserved IS NULL OR (typeof(input_tokens_reserved)='integer' AND input_tokens_reserved>=0)),
  output_tokens_reserved INTEGER CHECK(output_tokens_reserved IS NULL OR (typeof(output_tokens_reserved)='integer' AND output_tokens_reserved>=0)),
  input_tokens_actual INTEGER CHECK(input_tokens_actual IS NULL OR (typeof(input_tokens_actual)='integer' AND input_tokens_actual>=0)),
  output_tokens_actual INTEGER CHECK(output_tokens_actual IS NULL OR (typeof(output_tokens_actual)='integer' AND output_tokens_actual>=0)),
  streak_disposition TEXT CHECK(streak_disposition IS NULL OR streak_disposition IN ('success','upstream_failure','neutral')),
  failure_origin TEXT CHECK(
    failure_origin IS NULL OR failure_origin IN ('none','upstream_response','upstream_protocol','network','timeout','client_cancel','downstream','platform','legacy_unknown','recovery_unknown')
  ),
  pricing_details TEXT NOT NULL DEFAULT '{}' CHECK(
    typeof(pricing_details)='text'
    AND length(CAST(pricing_details AS BLOB))<=2048
    AND json_valid(pricing_details)
    AND json_type(pricing_details)='object'
  ),
  upstream_model_id TEXT NOT NULL DEFAULT '' CHECK(
    typeof(upstream_model_id)='text'
    AND length(upstream_model_id)<=512
    AND instr(upstream_model_id,char(0))=0
  ),
  CHECK((state='reserved'
          AND price_actual_milli IS NULL
          AND reward_actual_milli IS NULL
          AND calls_actual IS NULL
          AND tokens_actual IS NULL
          AND protocol_success IS NULL
          AND usage_unknown IS NULL
          AND finalized_at IS NULL)
      OR (state='committed'
          AND price_actual_milli IS NOT NULL
          AND reward_actual_milli IS NOT NULL
          AND calls_actual IS NOT NULL
          AND tokens_actual IS NOT NULL
          AND protocol_success IS NOT NULL
          AND usage_unknown IS NOT NULL
          AND finalized_at IS NOT NULL)
      OR (state='released'
          AND finalized_at IS NOT NULL
          AND ((price_actual_milli IS NULL
          AND reward_actual_milli IS NULL
          AND calls_actual IS NULL
          AND tokens_actual IS NULL
          AND protocol_success IS NULL
          AND usage_unknown IS NULL) OR (price_actual_milli IS NOT NULL
          AND reward_actual_milli IS NOT NULL
          AND calls_actual IS NOT NULL
          AND tokens_actual IS NOT NULL
          AND protocol_success IS NOT NULL
          AND usage_unknown IS NOT NULL))))
);
`

// Build both unique indexes after the offline copy. This lets SQLite sort
// their keys once and preserves the receipt rowid used for expiry ties.
const Indexes = `
CREATE UNIQUE INDEX idx_donation_usage_claim ON donation_usage_reservations(claim_id);
CREATE UNIQUE INDEX idx_donation_usage_order ON donation_usage_reservations(donation_key_id,generation_key,sequence_key);
`

// Guards apply to the live reservation and its relationship with the
// corresponding health record. Old and new receipts obey the same rules.
const Guards = `
CREATE TRIGGER generation_two_integer_type_donation_usage_reservations_insert_guard BEFORE INSERT ON donation_usage_reservations
WHEN (NEW.donation_key_id IS NOT NULL AND typeof(NEW.donation_key_id)<>'integer')
 OR (NEW.price_reserved_milli IS NOT NULL AND typeof(NEW.price_reserved_milli)<>'integer')
 OR (NEW.price_actual_milli IS NOT NULL AND typeof(NEW.price_actual_milli)<>'integer')
 OR (NEW.reward_actual_milli IS NOT NULL AND typeof(NEW.reward_actual_milli)<>'integer')
 OR (NEW.calls_reserved IS NOT NULL AND typeof(NEW.calls_reserved)<>'integer')
 OR (NEW.calls_actual IS NOT NULL AND typeof(NEW.calls_actual)<>'integer')
 OR (NEW.tokens_reserved IS NOT NULL AND typeof(NEW.tokens_reserved)<>'integer')
 OR (NEW.tokens_actual IS NOT NULL AND typeof(NEW.tokens_actual)<>'integer')
 OR (NEW.protocol_success IS NOT NULL AND typeof(NEW.protocol_success)<>'integer')
 OR (NEW.usage_unknown IS NOT NULL AND typeof(NEW.usage_unknown)<>'integer')
 OR (NEW.created_at IS NOT NULL AND typeof(NEW.created_at)<>'integer')
 OR (NEW.finalized_at IS NOT NULL AND typeof(NEW.finalized_at)<>'integer')
BEGIN SELECT RAISE(ABORT,'INTEGER column has non-integer storage'); END;
CREATE TRIGGER generation_two_integer_type_donation_usage_reservations_update_guard BEFORE UPDATE ON donation_usage_reservations
WHEN (NEW.donation_key_id IS NOT NULL AND typeof(NEW.donation_key_id)<>'integer')
 OR (NEW.price_reserved_milli IS NOT NULL AND typeof(NEW.price_reserved_milli)<>'integer')
 OR (NEW.price_actual_milli IS NOT NULL AND typeof(NEW.price_actual_milli)<>'integer')
 OR (NEW.reward_actual_milli IS NOT NULL AND typeof(NEW.reward_actual_milli)<>'integer')
 OR (NEW.calls_reserved IS NOT NULL AND typeof(NEW.calls_reserved)<>'integer')
 OR (NEW.calls_actual IS NOT NULL AND typeof(NEW.calls_actual)<>'integer')
 OR (NEW.tokens_reserved IS NOT NULL AND typeof(NEW.tokens_reserved)<>'integer')
 OR (NEW.tokens_actual IS NOT NULL AND typeof(NEW.tokens_actual)<>'integer')
 OR (NEW.protocol_success IS NOT NULL AND typeof(NEW.protocol_success)<>'integer')
 OR (NEW.usage_unknown IS NOT NULL AND typeof(NEW.usage_unknown)<>'integer')
 OR (NEW.created_at IS NOT NULL AND typeof(NEW.created_at)<>'integer')
 OR (NEW.finalized_at IS NOT NULL AND typeof(NEW.finalized_at)<>'integer')
BEGIN SELECT RAISE(ABORT,'INTEGER column has non-integer storage'); END;
CREATE TRIGGER donation_usage_reservations_token_vector_insert BEFORE INSERT ON donation_usage_reservations
WHEN (NEW.input_tokens_reserved IS NULL)<>(NEW.output_tokens_reserved IS NULL)
 OR (NEW.input_tokens_reserved IS NOT NULL AND (NEW.input_tokens_reserved>9223372036854775807-NEW.output_tokens_reserved OR NEW.input_tokens_reserved+NEW.output_tokens_reserved<>NEW.tokens_reserved))
BEGIN SELECT RAISE(ABORT,'invalid token reservation vector'); END;
CREATE TRIGGER donation_token_actual_insert BEFORE INSERT ON donation_usage_reservations
WHEN (NEW.input_tokens_actual IS NULL)<>(NEW.output_tokens_actual IS NULL)
 OR (NEW.input_tokens_actual IS NOT NULL AND (NEW.tokens_actual IS NULL OR NEW.input_tokens_actual>9223372036854775807-NEW.output_tokens_actual OR NEW.input_tokens_actual+NEW.output_tokens_actual<>NEW.tokens_actual))
BEGIN SELECT RAISE(ABORT,'invalid actual token vector'); END;
CREATE TRIGGER donation_usage_reservations_token_vector_update BEFORE UPDATE ON donation_usage_reservations
WHEN (NEW.input_tokens_reserved IS NULL)<>(NEW.output_tokens_reserved IS NULL)
 OR (NEW.input_tokens_reserved IS NOT NULL AND (NEW.input_tokens_reserved>9223372036854775807-NEW.output_tokens_reserved OR NEW.input_tokens_reserved+NEW.output_tokens_reserved<>NEW.tokens_reserved))
BEGIN SELECT RAISE(ABORT,'invalid token reservation vector'); END;
CREATE TRIGGER donation_token_actual_update BEFORE UPDATE ON donation_usage_reservations
WHEN (NEW.input_tokens_actual IS NULL)<>(NEW.output_tokens_actual IS NULL)
 OR (NEW.input_tokens_actual IS NOT NULL AND (NEW.tokens_actual IS NULL OR NEW.input_tokens_actual>9223372036854775807-NEW.output_tokens_actual OR NEW.input_tokens_actual+NEW.output_tokens_actual<>NEW.tokens_actual))
BEGIN SELECT RAISE(ABORT,'invalid actual token vector'); END;
CREATE TRIGGER donation_usage_reservations_outcome_insert_guard BEFORE INSERT ON donation_usage_reservations
WHEN NOT COALESCE((NEW.state IN ('reserved') AND NEW.streak_disposition IS NULL AND NEW.failure_origin IS NULL)
 OR (NEW.state IN ('committed','released') AND (
  (NEW.state='committed' AND NEW.streak_disposition='success' AND ((NEW.failure_origin='none' AND NEW.protocol_success=1) OR (NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout','client_cancel','downstream','platform','recovery_unknown') AND NEW.protocol_success=0)))
  OR (NEW.streak_disposition='upstream_failure' AND NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout') AND COALESCE(NEW.protocol_success,0)=0)
  OR (NEW.streak_disposition='neutral' AND (NEW.failure_origin IN ('client_cancel','downstream','platform','legacy_unknown','recovery_unknown') OR (NEW.failure_origin='upstream_response' AND EXISTS(SELECT 1 FROM dispatch_caller_parameter_errors ce WHERE ce.claim_id=NEW.claim_id)) OR (NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout') AND (EXISTS(SELECT 1 FROM dispatch_retry_after_observations r WHERE r.claim_id=NEW.claim_id AND r.http_status<>200) OR EXISTS(SELECT 1 FROM dispatch_smart_backoff_facts sb WHERE sb.claim_id=NEW.claim_id AND sb.period IS NOT NULL AND sb.accepted_at IS NULL)))) AND COALESCE(NEW.protocol_success,0)=0))),0)
BEGIN SELECT RAISE(ABORT,'invalid terminal outcome'); END;
CREATE TRIGGER donation_usage_reservations_outcome_update_guard BEFORE UPDATE ON donation_usage_reservations
WHEN NOT COALESCE((NEW.state IN ('reserved') AND NEW.streak_disposition IS NULL AND NEW.failure_origin IS NULL)
 OR (NEW.state IN ('committed','released') AND (
  (NEW.state='committed' AND NEW.streak_disposition='success' AND ((NEW.failure_origin='none' AND NEW.protocol_success=1) OR (NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout','client_cancel','downstream','platform','recovery_unknown') AND NEW.protocol_success=0)))
  OR (NEW.streak_disposition='upstream_failure' AND NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout') AND COALESCE(NEW.protocol_success,0)=0)
  OR (NEW.streak_disposition='neutral' AND (NEW.failure_origin IN ('client_cancel','downstream','platform','legacy_unknown','recovery_unknown') OR (NEW.failure_origin='upstream_response' AND EXISTS(SELECT 1 FROM dispatch_caller_parameter_errors ce WHERE ce.claim_id=NEW.claim_id)) OR (NEW.failure_origin IN ('upstream_response','upstream_protocol','network','timeout') AND ((EXISTS(SELECT 1 FROM dispatch_retry_after_observations r WHERE r.claim_id=NEW.claim_id AND r.http_status<>200) OR EXISTS(SELECT 1 FROM dispatch_smart_backoff_facts sb WHERE sb.claim_id=NEW.claim_id AND sb.period IS NOT NULL AND sb.accepted_at IS NULL)) OR (OLD.streak_disposition='neutral' AND OLD.failure_origin=NEW.failure_origin)))) AND COALESCE(NEW.protocol_success,0)=0))),0)
BEGIN SELECT RAISE(ABORT,'invalid terminal outcome'); END;
CREATE TRIGGER dispatch_service_health_origin_guard BEFORE INSERT ON dispatch_service_health
WHEN NEW.health_id IS NULL OR NEW.health_id<>NEW.health_id_snapshot OR NOT EXISTS(SELECT 1 FROM dispatch_claims c JOIN dispatch_claim_targets t ON t.claim_id=c.id JOIN donation_service_health h ON h.id=NEW.health_id JOIN donation_uses u ON u.id=h.use_id JOIN donation_usage_reservations r ON r.claim_id=c.id WHERE c.id=NEW.claim_id AND c.purpose='charity' AND c.state='claimed' AND t.authorization_kind='charity' AND t.use_id_snapshot=h.use_id AND t.endpoint_key_id_snapshot=h.endpoint_key_id AND t.credential_version_id=h.credential_version_id AND t.native_service_bit=h.native_service_bit AND u.donation_key_id=c.donation_key_id AND r.donation_key_id=c.donation_key_id AND NEW.streak_generation=h.streak_generation AND hex(NEW.claim_seq)<hex(h.next_claim_seq))
BEGIN SELECT RAISE(ABORT,'service health claim origin mismatch'); END;
CREATE TRIGGER dispatch_service_health_fold_guard BEFORE DELETE ON dispatch_service_health
WHEN EXISTS(SELECT 1 FROM donation_usage_reservations r JOIN donation_keys dk ON dk.id=r.donation_key_id WHERE r.claim_id=OLD.claim_id AND r.streak_generation=dk.streak_generation AND hex(r.claim_seq)>=hex(dk.next_fold_seq))
BEGIN SELECT RAISE(ABORT,'legacy cursor has not passed service health origin'); END;
CREATE INDEX idx_donation_usage_model_reserved ON donation_usage_reservations(donation_key_id,upstream_model_id,claim_id) WHERE state='reserved';
`
