package rewards

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
)

// The preview and the immutable recipient list run the same selection in
// separate snapshots. A funded broadcast must still cover the exact audience
// the administrator saw, even if one person replaced another at the same cost.
func (s *Service) selectRecipients(ctx context.Context, tx *sql.Tx, in Input, at int64, campaign string) (Preview, error) {
	out := Preview{At: at}
	confirm := in.Funding == fundingFund && in.Kind == "broadcast"
	digest := sha256.New()
	if confirm {
		in.PreviewToken = ""
		digest.Write([]byte(jsonText(in)))
	}
	assets := requiredBalances(in.Conditions)
	last := int64(0)
	for {
		rows, err := tx.QueryContext(ctx, recipientFacts+" AND id>? ORDER BY id LIMIT 256", at, last)
		if err != nil {
			return out, err
		}
		batch := make([]facts, 0, 256)
		for rows.Next() {
			f, err := scanFacts(rows, at)
			if err != nil {
				rows.Close()
				return out, err
			}
			batch = append(batch, f)
		}
		if err = rows.Close(); err != nil {
			return out, err
		}
		if err = rows.Err(); err != nil {
			return out, err
		}
		if len(batch) == 0 {
			break
		}
		ids := make([]int64, 0, len(batch))
		for _, f := range batch {
			last = f.user
			if err := assets.load(ctx, tx, &f); err != nil {
				return out, err
			}
			if !matches(in.Conditions, f) {
				continue
			}
			out.Matched++
			if f.banned {
				out.Banned++
			}
			if confirm {
				var row [9]byte
				binary.BigEndian.PutUint64(row[:], uint64(f.user))
				if f.banned {
					row[8] = 1
				}
				digest.Write(row[:])
			}
			if campaign != "" {
				ids = append(ids, f.user)
			}
		}
		if len(ids) > 0 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO reward_claims(campaign_id,user_id,status,created_at)
SELECT ?,value,'pending',? FROM json_each(?) ORDER BY key`, campaign, at, jsonText(ids)); err != nil {
				return out, err
			}
		}
		if len(batch) < 256 {
			break
		}
	}
	if confirm {
		out.PreviewToken = hex.EncodeToString(digest.Sum(nil))
	}
	return out, nil
}
