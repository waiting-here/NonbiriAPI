package creditfund

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

const Route = "/admin/api/credit-fund"

type Change struct {
	Revision int64        `json:"revision"`
	Action   string       `json:"action"`
	RetainBP *int64       `json:"retain_bp,omitempty"`
	Cap      string       `json:"cap_milli,omitempty"`
	Asset    ledger.Asset `json:"asset,omitempty"`
	Amount   string       `json:"amount_milli,omitempty"`
	Reason   string       `json:"reason,omitempty"`
	From     string       `json:"from,omitempty"`
	To       string       `json:"to,omitempty"`
	Welfare  *PoolRef     `json:"welfare,omitempty"`
	Thursday *PoolRef     `json:"thursday,omitempty"`
}

type Receipt struct {
	OperationID string `json:"operation_id,omitempty"`
	Status      Status `json:"status"`
}

func (c Change) validate() error {
	if c.Action != "pool_transfer" && (c.From != "" || c.To != "" || c.Welfare != nil || c.Thursday != nil) {
		return ErrInvalid
	}
	if c.Revision <= 0 {
		return ErrInvalid
	}
	if c.Action == "settings" {
		if c.RetainBP == nil || *c.RetainBP < 0 || *c.RetainBP > 10000 || c.Asset != "" || c.Amount != "" || c.Reason != "" {
			return ErrInvalid
		}
		if cap, err := ledger.ParseAmount(c.Cap); err != nil || cap.Sign() < 0 {
			return ErrInvalid
		}
		return nil
	}
	if c.Cap != "" || c.RetainBP != nil || c.Reason == "" || !utf8.ValidString(c.Reason) || utf8.RuneCountInString(c.Reason) > 256 {
		return ErrInvalid
	}
	switch c.Action {
	case "issue", "retire", "exchange":
		if c.Asset != ledger.General && c.Asset != ledger.Game {
			return ErrInvalid
		}
	case "pool_transfer":
		kind, ref := c.selectedPool()
		if c.Asset != ledger.General || !ref.valid(kind) {
			return ErrInvalid
		}
	case "deposit", "return":
		if c.Asset != ledger.General {
			return ErrInvalid
		}
	default:
		return ErrInvalid
	}
	n, err := ledger.ParseAmount(c.Amount)
	if err != nil || n.Sign() <= 0 {
		return ErrInvalid
	}
	return nil
}

// Change uses the existing admin receipt store. Replaying an accepted key
// returns its original outcome even after a restart. The revision is also
// checked for a new request, so an expired receipt cannot reapply an old edit.
func (s *Service) Change(ctx context.Context, admin int64, key string, c Change) (Receipt, error) {
	c.Reason = strings.TrimSpace(c.Reason)
	if err := c.validate(); err != nil {
		return Receipt{}, err
	}
	if _, err := idempotency.KeyHash(key); err != nil {
		return Receipt{}, ErrInvalid
	}
	actor, err := idempotency.ActorScopeHash("admin", strconv.FormatInt(admin, 10))
	if err != nil {
		return Receipt{}, ErrInvalid
	}
	body, err := idempotency.CanonicalJSON(c)
	if err != nil {
		return Receipt{}, ErrInvalid
	}
	hash, err := idempotency.RequestDigest(idempotency.DigestInput{ActorScopeHash: actor, Method: http.MethodPost, Route: Route, Body: body})
	if err != nil {
		return Receipt{}, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Receipt{}, err
	}
	defer tx.Rollback()
	if err = s.auth.AuthorizeAdmin(ctx, tx, admin); err != nil {
		return Receipt{}, err
	}
	at := s.now().Unix()
	managementlog.SelectAction(ctx, c.Action)
	managementlog.SetTarget(ctx, "credit_fund", "", "")
	d, err := idempotency.Begin(ctx, tx, idempotency.BeginInput{Scope: idempotency.ScopeControlMutation, ActorHash: actor, Key: key, RequestHash: hash, DecisionNow: at})
	if errors.Is(err, idempotency.ErrConflict) || errors.Is(err, idempotency.ErrInProgress) {
		return Receipt{}, ErrConflict
	}
	if err != nil {
		return Receipt{}, err
	}
	var out Receipt
	if d.Kind == idempotency.Replay {
		if err = json.Unmarshal(d.ResponseBody, &out); err != nil {
			return Receipt{}, err
		}
		return out, nil
	}
	result, err := tx.ExecContext(ctx, "UPDATE credit_fund SET revision=revision+1 WHERE id=1 AND revision=?", c.Revision)
	if err != nil {
		return Receipt{}, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return Receipt{}, err
	}
	if n != 1 {
		return Receipt{}, ErrConflict
	}
	if err = settleTx(ctx, tx, at); err != nil {
		return Receipt{}, err
	}
	// Start after automatic settlement so the administrator's change never
	// includes a batch of unrelated charges.
	before, err := readStatus(ctx, tx, at)
	if err != nil {
		return Receipt{}, err
	}
	if c.Action == "settings" {
		err = configure(ctx, tx, c)
	} else {
		out.OperationID, err = post(ctx, tx, admin, at, c, before)
	}
	if err != nil {
		return Receipt{}, err
	}
	out.Status, err = readStatus(ctx, tx, at)
	if err != nil {
		return Receipt{}, err
	}
	if c.Action == "pool_transfer" {
		kind, ref := c.selectedPool()
		if out.Status.pool(kind).ID != ref.ID {
			return Receipt{}, ErrInvariant
		}
	}
	answer, err := json.Marshal(out)
	if err != nil {
		return Receipt{}, err
	}
	recordChange(ctx, c.Action, before, out)
	if err = idempotency.Complete(ctx, tx, d, http.StatusOK, answer); err == nil {
		err = tx.Commit()
	}
	if err != nil {
		// The request boundary may still log this attempt. Amounts and a
		// ledger ID belong only to the event committed with the transaction.
		managementlog.SetResult(ctx, managementlog.Result{Items: []managementlog.Item{
			{Action: c.Action, TargetKind: "credit_fund"},
		}})
		return Receipt{}, err
	}
	if c.Action == "pool_transfer" && s.publishPools != nil {
		s.publishPools(ctx, activities.PublishFacts{Global: true})
	}
	return out, nil
}

func configure(ctx context.Context, tx *sql.Tx, c Change) error {
	cap, err := db.ParseU128Decimal(c.Cap)
	if err != nil {
		return ErrInvalid
	}
	result, err := tx.ExecContext(ctx, `UPDATE credit_fund SET retain_bp=?,cap_milli=? WHERE id=1
AND COALESCE((SELECT balance_mag FROM credit_accounts WHERE id=credit_fund.account_id),zeroblob(16))<=?`, *c.RetainBP, db.EncodeU128(cap), db.EncodeU128(cap))
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return ErrInsufficient
	}
	return err
}

func post(ctx context.Context, tx *sql.Tx, admin, at int64, c Change, before Status) (string, error) {
	meta, err := newMeta(admin, at)
	if err != nil {
		return "", err
	}
	source, err := ledger.CodedAssetAccount(ctx, tx, "platform", c.Asset)
	if err != nil {
		return "", err
	}
	amount, err := ledger.ParseAmount(c.Amount)
	if err != nil {
		return "", ErrInvalid
	}
	if c.Action == "retire" || c.Action == "return" || c.Action == "exchange" && c.Asset == ledger.General ||
		c.Action == "pool_transfer" && c.To == "platform" {
		amount, err = ledger.AmountFromBig(new(big.Int).Neg(amount.Big()))
		if err != nil {
			return "", err
		}
	}
	var plan ledger.Plan
	switch c.Action {
	case "issue", "retire":
		external, e := ledger.CodedAssetAccount(ctx, tx, "external", c.Asset)
		if e != nil {
			return "", e
		}
		plan, err = ledger.NewPlatformAdjustment(meta, source.ID, external.ID, c.Asset, amount, c.Reason)
	case "exchange":
		otherAsset := ledger.General
		if c.Asset == ledger.General {
			otherAsset = ledger.Game
		}
		other, e := ledger.CodedAssetAccount(ctx, tx, "platform", otherAsset)
		if e != nil {
			return "", e
		}
		p := ledger.AccountPair{General: source.ID, Game: other.ID}
		if c.Asset == ledger.Game {
			p.General, p.Game = p.Game, p.General
		}
		ge, e := ledger.CodedAccount(ctx, tx, "external")
		if e != nil {
			return "", e
		}
		ga, e := ledger.CodedAssetAccount(ctx, tx, "external", ledger.Game)
		if e != nil {
			return "", e
		}
		plan, err = ledger.NewPlatformExchange(meta, p, ledger.AccountPair{General: ge.ID, Game: ga.ID}, amount, c.Reason)
	case "deposit", "return":
		pool, e := transferAccount(ctx, tx, amount, at)
		if e != nil {
			return "", e
		}
		plan, err = ledger.NewFundTransfer(meta, source.ID, pool, amount, c.Reason)
	case "pool_transfer":
		pool, e := c.transferPoolAccount(ctx, tx, before)
		if e != nil {
			return "", e
		}
		plan, err = ledger.NewPoolTransfer(meta, source.ID, pool, amount, c.Reason)
	default:
		return "", ErrInvalid
	}
	if err != nil {
		return "", err
	}
	_, err = ledger.Apply(ctx, tx, plan)
	if errors.Is(err, ledger.ErrInsufficientBalance) {
		return "", ErrInsufficient
	}
	if errors.Is(err, ledger.ErrInvalidAmount) {
		return "", ErrInvalid
	}
	return meta.OperationID, err
}

func transferAccount(ctx context.Context, tx *sql.Tx, delta ledger.Amount, at int64) (int64, error) {
	var account sql.NullInt64
	var cap, balance []byte
	if err := tx.QueryRowContext(ctx, `SELECT f.account_id,f.cap_milli,COALESCE(a.balance_mag,zeroblob(16))
FROM credit_fund f LEFT JOIN credit_accounts a ON a.id=f.account_id WHERE f.id=1`).Scan(&account, &cap, &balance); err != nil {
		return 0, err
	}
	if delta.Sign() < 0 {
		if err := clearExpiredTx(ctx, tx, at); err != nil {
			return 0, err
		}
	}
	locked, _, err := committedTx(ctx, tx, at)
	if err != nil {
		return 0, err
	}
	next := new(big.Int).Add(new(big.Int).SetBytes(balance), delta.Big())
	if next.Cmp(locked) < 0 || next.Cmp(new(big.Int).SetBytes(cap)) > 0 {
		return 0, ErrInsufficient
	}
	if account.Valid {
		return account.Int64, nil
	}
	id, err := db.GenerateOpaqueID("pol_")
	if err != nil {
		return 0, err
	}
	a, err := ledger.CreatePoolAccount(ctx, tx, id, at)
	if err != nil {
		return 0, err
	}
	err = changed(tx.ExecContext(ctx, "UPDATE credit_fund SET account_id=?,pool_id=? WHERE id=1 AND account_id IS NULL", a.ID, id))
	return a.ID, err
}
