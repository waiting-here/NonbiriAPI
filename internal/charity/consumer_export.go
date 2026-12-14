package charity

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/usageinfo"
)

// ConsumerExport is the closed, identity-free aggregate of the account's
// charity consumption. It contains no model, donation, endpoint, key, claim,
// worker, or ledger identity.
type ConsumerExport struct {
	UsageDetails        contract.Usage
	UsageDetailsPresent bool
	RequestCount        string
	OriginalCharge      string
	Charged             string
	Saved               string
	DonorReward         string
	UncachedInput       string
	CacheWriteInput     string
	CacheReadInput      string
	Output              string
	UsageUnknownCount   string
}

// FinishConsumerExport rechecks a prepared aggregate in the final authorized
// transaction. Preparation does not hold a reader open across the two steps.
type FinishConsumerExport func(context.Context, *sql.Tx) (ConsumerExport, error)

// The file contains one summary, not a collection of receipts. Stream its
// immutable prefix on the read pool, including expired rows in the membership
// check but never in the amounts. Stop at the first mutable request: folding
// usage in creation order preserves the earliest missing-detail reason.
func (s *Service) PrepareConsumerTx(ctx context.Context, tx *sql.Tx, userID, decisionNow int64) (FinishConsumerExport, error) {
	if s == nil || ctx == nil || tx == nil || userID <= 0 || !validTime(decisionNow) {
		return nil, claim.ErrInvalidInput
	}
	cutoff := decisionNow - terminalRetention
	prefix := consumerTotals{usage: usageinfo.Zero()}
	end, err := prefix.scan(ctx, tx, userID, cutoff, consumerPosition{}, true)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, tx *sql.Tx) (ConsumerExport, error) {
		if ctx == nil || tx == nil {
			return ConsumerExport{}, claim.ErrInvalidInput
		}
		start := consumerPosition{}
		total := consumerTotals{usage: usageinfo.Zero()}
		if end.rows > 0 {
			// The user/time/id index covers this check. Once finalized, amounts
			// and order never change. A removal reduces the count. Any insertion
			// into this prefix, even at an earlier timestamp and paired with a
			// removal, raises the high ID (AUTOINCREMENT). Re-read on either race.
			var n, high int64
			if err := tx.QueryRowContext(ctx, `SELECT count(*),coalesce(max(id),0)
FROM charity_reservations WHERE user_id=? AND (created_at,id)<=(?,?)`,
				userID, end.at, end.id).Scan(&n, &high); err != nil {
				return ConsumerExport{}, fmt.Errorf("charity: confirm export prefix: %w", err)
			}
			if n == end.rows && high == end.maxID {
				start = end
				total.requests, total.usage, total.present = prefix.requests, prefix.usage, prefix.present
				for i := range total.values {
					total.values[i].Set(&prefix.values[i])
				}
			}
		}
		if _, err := total.scan(ctx, tx, userID, cutoff, start, false); err != nil {
			return ConsumerExport{}, err
		}
		return total.result(), nil
	}, nil
}

type consumerPosition struct{ at, id, rows, maxID int64 }

const (
	originalMilli = iota
	chargedMilli
	rewardMilli
	uncachedTokens
	writeTokens
	readTokens
	outputTokens
	unknownReports
	consumerValueCount
)

type consumerTotals struct {
	requests int64
	values   [consumerValueCount]big.Int
	usage    contract.Usage
	present  bool
}

func (sum *consumerTotals) scan(ctx context.Context, tx *sql.Tx, userID, cutoff int64, after consumerPosition, prepare bool) (consumerPosition, error) {
	query := `SELECT created_at,id,state,finalized_at,original_charge_milli,user_charge_milli,
 donor_reward_total_mag,usage_uncached_input_tokens,cache_write_input_tokens,
 cache_read_input_tokens,usage_output_tokens,usage_unknown,usage_details
FROM charity_reservations WHERE user_id=?`
	args := []any{userID}
	if after.rows > 0 {
		query += ` AND (created_at,id)>(?,?)`
		args = append(args, after.at, after.id)
	}
	rows, err := tx.QueryContext(ctx, query+` ORDER BY created_at,id`, args...)
	if err != nil {
		return after, fmt.Errorf("charity: read consumer export: %w", err)
	}
	defer rows.Close()
	var id, at int64
	var state, details string
	var final sql.NullInt64
	var reward sql.RawBytes
	var values [consumerValueCount]int64
	var amount big.Int
	for rows.Next() {
		if err := rows.Scan(&at, &id, &state, &final, &values[originalMilli], &values[chargedMilli], &reward,
			&values[uncachedTokens], &values[writeTokens], &values[readTokens], &values[outputTokens], &values[unknownReports], &details); err != nil {
			return after, fmt.Errorf("charity: scan consumer export: %w", err)
		}
		active := state == "reserved" || state == "dispatched"
		if active && prepare {
			break
		}
		after.at, after.id = at, id
		after.maxID = max(after.maxID, id)
		after.rows++
		if !active && (!final.Valid || final.Int64 <= cutoff) {
			continue
		}
		if values[chargedMilli] > values[originalMilli] || values[unknownReports] > 1 || len(reward) != len(db.U128{}) {
			return after, claim.ErrInvariant
		}
		for i, n := range values {
			if n < 0 {
				return after, claim.ErrInvariant
			}
			if i == rewardMilli {
				amount.SetBytes(reward)
			} else {
				amount.SetInt64(n)
			}
			value := &sum.values[i]
			if value.Add(value, &amount).BitLen() > 128 {
				return after, claim.ErrInvariant
			}
		}
		usage, err := usageinfo.Apply(contract.Usage{
			Present:             values[unknownReports] == 0,
			UncachedInputTokens: values[uncachedTokens], CacheWriteInputTokens: values[writeTokens],
			CacheReadInputTokens: values[readTokens], OutputTokens: values[outputTokens],
		}, details)
		if err != nil {
			return after, claim.ErrInvariant
		}
		sum.usage, err = usageinfo.AddUsage(sum.usage, usage)
		if err != nil && !errors.Is(err, usageinfo.ErrOverflow) {
			return after, claim.ErrInvariant
		}
		sum.present = sum.present || (details != "" && strings.TrimSpace(details) != "{}")
		sum.requests++
	}
	if err := rows.Err(); err != nil {
		return after, fmt.Errorf("charity: iterate consumer export: %w", err)
	}
	return after, rows.Close()
}

func (sum *consumerTotals) result() ConsumerExport {
	v := &sum.values
	if !sum.present {
		sum.usage = contract.Usage{}
	}
	return ConsumerExport{
		UsageDetails: sum.usage, UsageDetailsPresent: sum.present, RequestCount: strconv.FormatInt(sum.requests, 10),
		OriginalCharge: formatConsumerMilli(&v[originalMilli]), Charged: formatConsumerMilli(&v[chargedMilli]),
		Saved:         formatConsumerMilli(new(big.Int).Sub(&v[originalMilli], &v[chargedMilli])),
		DonorReward:   formatConsumerMilli(&v[rewardMilli]),
		UncachedInput: v[uncachedTokens].String(), CacheWriteInput: v[writeTokens].String(),
		CacheReadInput: v[readTokens].String(), Output: v[outputTokens].String(), UsageUnknownCount: v[unknownReports].String(),
	}
}

func formatConsumerMilli(value *big.Int) string {
	if value == nil || value.Sign() == 0 {
		return "0"
	}
	whole, remainder := new(big.Int), new(big.Int)
	whole.QuoRem(value, big.NewInt(1000), remainder)
	text := whole.String()
	if remainder.Sign() == 0 {
		return text
	}
	fraction := fmt.Sprintf("%03d", remainder.Int64())
	for fraction[len(fraction)-1] == '0' {
		fraction = fraction[:len(fraction)-1]
	}
	return text + "." + fraction
}
