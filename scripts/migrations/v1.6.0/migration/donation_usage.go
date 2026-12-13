package migration

import "github.com/waiting-here/NonbiriAPI/internal/db/donorreceipt"

// Convert only in the explicit upgrader. Keep the rowids and original
// expiry times, including receipts detached by account deletion. The
// released counters are unsigned, so casting through INTEGER would lose
// values above 2^63-1. Count whole bytes after trimming zero hex digits.
const copyDonationUsage = `
DROP TRIGGER dispatch_service_health_origin_guard;
DROP TRIGGER dispatch_service_health_fold_guard;
ALTER TABLE donation_usage_reservations RENAME TO released_donation_usage;
` + donorreceipt.Table + `
INSERT INTO donation_usage_reservations (
    receipt_row,claim_id,donation_key_id,generation_key,sequence_key,price_reserved_milli,
    price_actual_milli,reward_actual_milli,calls_reserved,calls_actual,tokens_reserved,
    tokens_actual,protocol_success,usage_unknown,state,created_at,finalized_at,
    input_tokens_reserved,output_tokens_reserved,input_tokens_actual,output_tokens_actual,
    streak_disposition,failure_origin,pricing_details,upstream_model_id
)
SELECT rowid,claim_id,donation_key_id,
    CAST(unhex(printf('%02X',g)) || substr(streak_generation,17-g) AS BLOB),
    CAST(unhex(printf('%02X',s)) || substr(claim_seq,17-s) AS BLOB),
    price_reserved_milli,price_actual_milli,reward_actual_milli,calls_reserved,calls_actual,
    tokens_reserved,tokens_actual,protocol_success,usage_unknown,state,created_at,
    finalized_at,input_tokens_reserved,output_tokens_reserved,input_tokens_actual,
    output_tokens_actual,streak_disposition,failure_origin,pricing_details,upstream_model_id
FROM (
    SELECT rowid, *,
        CASE WHEN typeof(streak_generation)='blob' AND length(streak_generation)=16
             THEN (length(ltrim(hex(streak_generation),'0'))+1)/2 END AS g,
        CASE WHEN typeof(claim_seq)='blob' AND length(claim_seq)=16
             THEN (length(ltrim(hex(claim_seq),'0'))+1)/2 END AS s
    FROM released_donation_usage NOT INDEXED
);
DROP TABLE released_donation_usage;
` + donorreceipt.Indexes + donorreceipt.Guards
