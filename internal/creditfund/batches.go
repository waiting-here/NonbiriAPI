package creditfund

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"math/big"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

// Retention carries fractions of one millicredit across batches. All
// collected penalties are retired, including when the ordinary rate is 100%.
type batch struct {
	rate                         int64
	count, since                 int64
	fees, penalty, keep, retire  *big.Int
	remainder                    int64
	retained, retired, penalties *big.Int
	last                         int64
}

func readBatch(ctx context.Context, tx *sql.Tx) (batch, error) {
	var b batch
	var fees, penalty, retained, retired, penalties []byte
	err := tx.QueryRowContext(ctx, `SELECT retain_bp,pending_count,pending_since,pending_milli,
pending_penalty_milli,remainder,retained_milli,retired_milli,penalty_milli,settled_at FROM credit_fund WHERE id=1`).
		Scan(&b.rate, &b.count, &b.since, &fees, &penalty, &b.remainder, &retained, &retired, &penalties, &b.last)
	if err != nil {
		return b, err
	}
	b.fees, b.penalty = new(big.Int).SetBytes(fees), new(big.Int).SetBytes(penalty)
	b.retained, b.retired, b.penalties = new(big.Int).SetBytes(retained), new(big.Int).SetBytes(retired), new(big.Int).SetBytes(penalties)
	b.keep, b.retire, b.remainder = split(b.fees, b.penalty, b.rate, b.remainder)
	return b, nil
}

func split(fees, penalties *big.Int, rate, remainder int64) (*big.Int, *big.Int, int64) {
	numerator := new(big.Int).Mul(fees, big.NewInt(rate))
	numerator.Add(numerator, big.NewInt(remainder))
	keep, frac := new(big.Int), new(big.Int)
	keep.QuoRem(numerator, big.NewInt(10000), frac)
	retire := new(big.Int).Sub(fees, keep)
	retire.Add(retire, penalties)
	return keep, retire, frac.Int64()
}

func newMeta(actor, at int64) (ledger.Meta, error) {
	id, err := db.GenerateOpaqueID("op_")
	return ledger.Meta{OperationID: id, ActorUserID: actor, CreatedAt: at}, err
}

type settlementNote struct {
	Calls     int64  `json:"calls"`
	From      int64  `json:"from"`
	Rate      int64  `json:"retain_bp"`
	Fees      string `json:"fees_milli"`
	Penalties string `json:"penalty_milli"`
	Kept      string `json:"retained_milli"`
}

// settleTx is also called before applying a rate change. Settlements queued
// under the previous rate must never be repriced by a subsequent edit.
func settleTx(ctx context.Context, tx *sql.Tx, at int64) error {
	b, err := readBatch(ctx, tx)
	if err != nil || b.count == 0 {
		return err
	}
	if b.retire.Sign() > 0 {
		p, err := ledger.CodedAccount(ctx, tx, "platform")
		if err != nil {
			return err
		}
		e, err := ledger.CodedAccount(ctx, tx, "external")
		if err != nil {
			return err
		}
		meta, err := newMeta(0, at)
		if err != nil {
			return err
		}
		amount, err := ledger.AmountFromBig(b.retire)
		if err != nil {
			return err
		}
		note, err := json.Marshal(settlementNote{Calls: b.count, From: b.since, Rate: b.rate, Fees: b.fees.String(), Penalties: b.penalty.String(), Kept: b.keep.String()})
		if err != nil {
			return err
		}
		plan, err := ledger.NewCharityRetirement(meta, p.ID, e.ID, amount, string(note))
		if err != nil {
			return err
		}
		if _, err = ledger.Apply(ctx, tx, plan); err != nil {
			return err
		}
	}
	retained, err := magnitude(b.retained.Add(b.retained, b.keep))
	if err != nil {
		return err
	}
	retired, err := magnitude(b.retired.Add(b.retired, b.retire))
	if err != nil {
		return err
	}
	penalty, err := magnitude(b.penalties.Add(b.penalties, b.penalty))
	if err != nil {
		return err
	}
	return changed(tx.ExecContext(ctx, `UPDATE credit_fund SET pending_milli=zeroblob(16),
pending_penalty_milli=zeroblob(16),pending_count=0,pending_since=0,remainder=?,
retained_milli=?,retired_milli=?,penalty_milli=?,settled_at=? WHERE id=1`,
		b.remainder, retained, retired, penalty, at))
}

func (s *Service) settle(ctx context.Context) error {
	// Most quiet periods take no write lock. Re-read the counters under the
	// same write transaction that clears them, including after a restart.
	var due bool
	if err := s.read.QueryRowContext(ctx, "SELECT pending_count>0 FROM credit_fund WHERE id=1").Scan(&due); err != nil || !due {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = settleTx(ctx, tx, s.now().Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

// Run processes unfinished batches on restart. Failure leaves both the
// original platform posting and its counter intact for a later retry.
func (s *Service) Run(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		deadline, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := s.settle(deadline)
		cancel()
		delay := 5 * time.Minute
		if err != nil && ctx.Err() == nil {
			slog.WarnContext(ctx, "community fee retirement deferred")
			delay = time.Minute
		}
		timer.Reset(delay)
	}
}
