package rewards

import (
	"context"
	"database/sql"
	"math/big"

	"github.com/waiting-here/NonbiriAPI/internal/creditfund"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
)

const (
	fundingStandard = "standard"
	fundingFund     = "fund"
)

func validateFunding(in Input) error {
	switch in.Funding {
	case "", fundingStandard:
		if in.PreviewToken != "" {
			return ErrInvalid
		}
		return nil
	case fundingFund:
		if in.Kind == "code" && (in.Quota == nil || in.PreviewToken != "") {
			return ErrInvalid
		}
		_, err := generalPerClaim(in.Rewards)
		return err
	default:
		return ErrInvalid
	}
}

// Reward bundles contain at most one item of each kind. Only general credits
// can draw on the fund. Other items keep their existing grant rules.
func generalPerClaim(items []rewardasset.Item) (ledger.Amount, error) {
	for _, item := range items {
		if item.Asset == string(ledger.General) {
			return creditAmount(item)
		}
	}
	return ledger.Amount{}, ErrInvalid
}

// Never use the current number of eligible users to price a code. Its
// conditions may be met by different accounts before the last slot is used.
func requiredFund(in Input, matched, claimed, at int64) (ledger.Amount, error) {
	slots := matched
	if in.Kind == "code" {
		if in.Quota == nil || *in.Quota < claimed {
			return ledger.Amount{}, ErrInvalid
		}
		if !in.Enabled || in.EndsAt != nil && at >= *in.EndsAt {
			return ledger.Amount{}, nil
		}
		slots = *in.Quota - claimed
	}
	unit, err := generalPerClaim(in.Rewards)
	if err != nil {
		return ledger.Amount{}, err
	}
	return ledger.AmountFromBig(new(big.Int).Mul(unit.Big(), big.NewInt(slots)))
}

// Keep a zero allocation for paused, exhausted and expired codes. A later
// update must reserve the new total rather than switch back to issuance.
func reserveFund(ctx context.Context, tx *sql.Tx, id string, in Input, matched, claimed, at int64) error {
	if in.Funding != fundingFund {
		return nil
	}
	target, err := requiredFund(in, matched, claimed, at)
	if err != nil {
		return err
	}
	return creditfund.ReserveTx(ctx, tx, id, target, at)
}

func releaseSkipped(ctx context.Context, tx *sql.Tx, c Campaign, at int64) error {
	if c.Funding != fundingFund {
		return nil
	}
	unit, err := generalPerClaim(c.Rewards)
	if err != nil {
		return err
	}
	return creditfund.ReduceTx(ctx, tx, c.ID, unit, at)
}

func (s *Service) expireAllocations(ctx context.Context, limit int) error {
	at, err := s.now()
	if err != nil {
		return err
	}
	due, err := creditfund.HasExpired(ctx, s.config.ReadDatabase, at)
	if err != nil || !due {
		return err
	}
	tx, err := s.config.Database.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Edits, redemptions and other workers may have won the writer since the
	// probe. Decide again inside the transaction using the latest deadline.
	at, err = s.now()
	if err != nil {
		return err
	}
	if err = creditfund.ReleaseExpiredTx(ctx, tx, at, limit); err != nil {
		return err
	}
	return tx.Commit()
}
