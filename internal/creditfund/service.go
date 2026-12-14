package creditfund

import (
	"context"
	"database/sql"
	"math/big"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

type AdminAuthorizer interface {
	AuthorizeAdmin(context.Context, *sql.Tx, int64) error
}
type Service struct {
	db, read     *sql.DB
	auth         AdminAuthorizer
	now          func() time.Time
	publishPools func(context.Context, activities.PublishFacts)
}

func New(writer, reader *sql.DB, auth AdminAuthorizer) *Service {
	return &Service{db: writer, read: reader, auth: auth, now: time.Now}
}

// SetPoolPublisher connects the activity stream at startup.
func (s *Service) SetPoolPublisher(publish func(context.Context, activities.PublishFacts)) {
	s.publishPools = publish
}

// Status keeps the two assets separate. PlatformGeneral is the posted
// balance. Subtract NextRetirement to see the balance after the next batch.
type Status struct {
	At              int64                  `json:"at"`
	Revision        int64                  `json:"revision"`
	RetainBP        int64                  `json:"retain_bp"`
	PlatformGeneral string                 `json:"platform_general_milli"`
	PlatformGame    string                 `json:"platform_game_milli"`
	Cap             string                 `json:"cap_milli"`
	Fund            string                 `json:"fund_milli"`
	Reserved        string                 `json:"reserved_milli"`
	NextReleaseAt   int64                  `json:"next_release_at,omitempty"`
	Available       string                 `json:"available_milli"`
	PendingCount    int64                  `json:"pending_count"`
	PendingSince    int64                  `json:"pending_since"`
	PendingFees     string                 `json:"pending_milli"`
	PendingPenalty  string                 `json:"pending_penalty_milli"`
	NextRetirement  string                 `json:"next_retirement_milli"`
	Retired         string                 `json:"retired_milli"`
	Retained        string                 `json:"retained_milli"`
	Penalties       string                 `json:"penalty_milli"`
	LastSettledAt   int64                  `json:"settled_at"`
	Welfare         activities.FundingPool `json:"welfare"`
	Thursday        activities.FundingPool `json:"thursday"`
}

func (s *Service) Status(ctx context.Context, admin int64) (Status, error) {
	tx, err := s.read.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Status{}, err
	}
	defer tx.Rollback()
	if err = s.auth.AuthorizeAdmin(ctx, tx, admin); err != nil {
		return Status{}, err
	}
	result, err := readStatus(ctx, tx, s.now().Unix())
	if err != nil {
		return Status{}, err
	}
	return result, tx.Commit()
}

func readStatus(ctx context.Context, tx *sql.Tx, at int64) (Status, error) {
	var st Status
	b, err := readBatch(ctx, tx)
	if err != nil {
		return st, err
	}
	general, err := ledger.CodedAccount(ctx, tx, "platform")
	if err != nil {
		return st, err
	}
	game, err := ledger.CodedAssetAccount(ctx, tx, "platform", ledger.Game)
	if err != nil {
		return st, err
	}
	var capRaw, fundRaw []byte
	if err = tx.QueryRowContext(ctx, `SELECT f.revision,f.cap_milli,COALESCE(a.balance_mag,zeroblob(16))
FROM credit_fund f LEFT JOIN credit_accounts a ON a.id=f.account_id WHERE f.id=1`).Scan(&st.Revision, &capRaw, &fundRaw); err != nil {
		return st, err
	}
	held, next, err := committedTx(ctx, tx, at)
	if err != nil {
		return st, err
	}
	fund := new(big.Int).SetBytes(fundRaw)
	cap := new(big.Int).SetBytes(capRaw)
	if fund.Cmp(held) < 0 || fund.Cmp(cap) > 0 {
		return st, ErrInvariant
	}
	st.At, st.RetainBP, st.NextReleaseAt = at, b.rate, next
	st.PlatformGeneral, st.PlatformGame = general.Balance.Decimal(), game.Balance.Decimal()
	st.Cap, st.Fund, st.Reserved, st.Available = cap.String(), fund.String(), held.String(), new(big.Int).Sub(fund, held).String()
	st.PendingCount, st.PendingSince = b.count, b.since
	st.PendingFees, st.PendingPenalty, st.NextRetirement = b.fees.String(), b.penalty.String(), b.retire.String()
	st.Retired, st.Retained, st.Penalties = b.retired.String(), b.retained.String(), b.penalties.String()
	st.LastSettledAt = b.last
	st.Welfare, st.Thursday = activities.FundingPools(ctx, tx, at)
	return st, ctx.Err()
}
