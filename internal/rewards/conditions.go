package rewards

import (
	"context"
	"database/sql"
	"errors"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/gacha"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	whaleasset "github.com/waiting-here/NonbiriAPI/internal/whalehaven/assets"
	"math/big"
	"strconv"
	"strings"
)

func validateCondition(c Condition) error { nodes := 0; return checkCondition(c, 0, &nodes) }
func checkCondition(c Condition, depth int, nodes *int) error {
	*nodes++
	if depth > 8 || *nodes > 64 {
		return ErrInvalid
	}
	group := c.Field == "" && c.Asset == "" && c.Compare == "" && c.Value == ""
	switch c.Op {
	case "all":
		if !group || len(c.Children) != 0 {
			return ErrInvalid
		}
	case "and", "or", "not":
		if !group || len(c.Children) < 1 || len(c.Children) > 16 || c.Op == "not" && len(c.Children) != 1 {
			return ErrInvalid
		}
		for _, child := range c.Children {
			if err := checkCondition(child, depth+1, nodes); err != nil {
				return err
			}
		}
	case "compare":
		if len(c.Children) > 0 {
			return ErrInvalid
		}
		switch c.Compare {
		case "eq", "ne", "gt", "gte", "lt", "lte":
		default:
			return ErrInvalid
		}
		precision := 0
		signed := false
		switch c.Field {
		case "level":
			n, e := strconv.Atoi(c.Value)
			if e != nil || n < 1 || n > 6 || c.Asset != "" {
				return ErrInvalid
			}
		case "banned":
			if c.Asset != "" || c.Value != "true" && c.Value != "false" || c.Compare != "eq" && c.Compare != "ne" {
				return ErrInvalid
			}
			return nil
		case "donation":
			precision = 3
			if c.Asset != "" {
				return ErrInvalid
			}
		case "registered_at", "registered_days":
			if c.Asset != "" {
				return ErrInvalid
			}
		case "asset":
			a, ok := assetByID[c.Asset]
			if !ok {
				return ErrInvalid
			}
			precision = a.Precision
			signed = c.Asset == "general" || c.Asset == "game"
		default:
			return ErrInvalid
		}
		if _, err := decimal(c.Value, precision, signed); err != nil {
			return err
		}
	default:
		return ErrInvalid
	}
	return nil
}

type facts struct {
	user, created, at int64
	level             int
	banned            bool
	donation          *big.Rat
	assets            map[string]*big.Rat
}

const recipientFacts = `SELECT id,COALESCE(level,auto_level),created_at,donation_credit_mag,
 (is_banned=1 AND (banned_until IS NULL OR banned_until>?))
 FROM users WHERE is_admin=0 AND NOT EXISTS(SELECT 1 FROM user_deletion_markers WHERE user_id=users.id)`

func scanFacts(row scanner, at int64) (facts, error) {
	f := facts{at: at}
	var raw []byte
	if err := row.Scan(&f.user, &f.level, &f.created, &raw, &f.banned); err != nil {
		return f, err
	}
	n, err := db.DecodeU128(raw)
	if err != nil {
		return f, err
	}
	f.donation = new(big.Rat).SetFrac(n.Big(), big.NewInt(1000))
	return f, nil
}

func loadFacts(ctx context.Context, tx *sql.Tx, user, at int64, c Condition) (facts, error) {
	f, err := scanFacts(tx.QueryRowContext(ctx, recipientFacts+" AND id=?", at, user), at)
	if err != nil {
		return f, err
	}
	err = requiredBalances(c).load(ctx, tx, &f)
	return f, err
}

type assetReaders struct {
	wallets []ledger.Asset
	games   []func(context.Context, *sql.Tx, int64) (map[string]string, error)
}

// A condition on a wallet should not fetch every player's cards, fish and
// inventory. Evaluate each referenced balance source once per candidate.
func requiredBalances(c Condition) assetReaders {
	wanted := map[string]bool{}
	var visit func(Condition)
	visit = func(c Condition) {
		if c.Field == "asset" {
			group, _, _ := strings.Cut(c.Asset, ":")
			wanted[group] = true
		}
		for _, child := range c.Children {
			visit(child)
		}
	}
	visit(c)
	var readers assetReaders
	for _, asset := range ledger.Assets() {
		if wanted[string(asset)] {
			readers.wallets = append(readers.wallets, asset)
		}
	}
	if wanted["gacha"] {
		readers.games = append(readers.games, gacha.RewardBalancesTx)
	}
	if wanted["lake"] {
		readers.games = append(readers.games, lakenotes.RewardBalancesTx)
	}
	if wanted["whale"] {
		readers.games = append(readers.games, whaleasset.RewardBalancesTx)
	}
	return readers
}

func (r assetReaders) load(ctx context.Context, tx *sql.Tx, f *facts) error {
	if len(r.wallets) == 0 && len(r.games) == 0 {
		return nil
	}
	f.assets = map[string]*big.Rat{}
	for _, asset := range r.wallets {
		a, err := ledger.UserAssetAccount(ctx, tx, f.user, asset)
		if errors.Is(err, ledger.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		f.assets[string(asset)] = new(big.Rat).SetFrac(a.Balance.Big(), big.NewInt(1000))
	}
	for _, read := range r.games {
		balances, err := read(ctx, tx, f.user)
		if err != nil {
			return err
		}
		for id, v := range balances {
			n, ok := new(big.Rat).SetString(v)
			if !ok {
				return ErrInvalid
			}
			f.assets[id] = n
		}
	}
	return nil
}

func matches(c Condition, f facts) bool {
	switch c.Op {
	case "all":
		return true
	case "not":
		return !matches(c.Children[0], f)
	case "and":
		for _, child := range c.Children {
			if !matches(child, f) {
				return false
			}
		}
		return true
	case "or":
		for _, child := range c.Children {
			if matches(child, f) {
				return true
			}
		}
		return false
	}
	if c.Field == "banned" {
		eq := f.banned == (c.Value == "true")
		if c.Compare == "ne" {
			return !eq
		}
		return eq
	}
	actual := new(big.Rat)
	switch c.Field {
	case "level":
		actual.SetInt64(int64(f.level))
	case "registered_at":
		actual.SetInt64(f.created)
	case "registered_days":
		actual.SetInt64(max(0, (f.at-f.created)/86400))
	case "donation":
		actual = f.donation
	case "asset":
		if n, ok := f.assets[c.Asset]; ok {
			actual = n
		}
	}
	value, _ := new(big.Rat).SetString(c.Value)
	n := actual.Cmp(value)
	switch c.Compare {
	case "eq":
		return n == 0
	case "ne":
		return n != 0
	case "gt":
		return n > 0
	case "gte":
		return n >= 0
	case "lt":
		return n < 0
	case "lte":
		return n <= 0
	}
	return false
}
