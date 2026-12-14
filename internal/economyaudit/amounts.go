package economyaudit

import (
	"database/sql"
	"math/big"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

type measures struct {
	issued, reclaimed, income, expense, transfer big.Int
	platformIn, platformOut                      big.Int
	missingSplit                                 bool
	count                                        int64
}

func (m *measures) amounts() [7]*big.Int {
	return [7]*big.Int{&m.issued, &m.reclaimed, &m.income, &m.expense, &m.transfer, &m.platformIn, &m.platformOut}
}

func (m *measures) add(n *measures) error {
	if n == nil || n.count < 0 || m.count > int64(^uint64(0)>>1)-n.count {
		return ErrInvariant
	}
	m.missingSplit = m.missingSplit || n.missingSplit
	m.count += n.count
	right := n.amounts()
	for i, amount := range m.amounts() {
		amount.Add(amount, right[i])
		if amount.Sign() < 0 || len(amount.String()) > 64 {
			return ErrInvariant
		}
	}
	return nil
}

func (m *measures) subtract(n *measures) error {
	if n == nil || n.count < 0 || n.count > m.count {
		return ErrInvariant
	}
	left, right := m.amounts(), n.amounts()
	// Only raw, retained entries are removed from a complete hour.
	if n.missingSplit {
		return ErrInvariant
	}
	for i := range left {
		if m.missingSplit && i >= 5 {
			continue
		}
		if right[i].Sign() < 0 || left[i].Cmp(right[i]) < 0 {
			return ErrInvariant
		}
	}
	for i := range left {
		if m.missingSplit && i >= 5 {
			continue
		}
		left[i].Sub(left[i], right[i])
	}
	m.count -= n.count
	if m.count == 0 {
		for _, amount := range left {
			if amount.Sign() != 0 {
				return ErrInvariant
			}
		}
	}
	return nil
}

func (m *measures) wire() Metrics {
	out := Metrics{Issued: m.issued.String(), Reclaimed: m.reclaimed.String(), UserIncome: m.income.String(), UserExpense: m.expense.String(), InternalTransfer: m.transfer.String(), Operations: strconv.FormatInt(m.count, 10)}
	if !m.missingSplit {
		out.PlatformIn, out.PlatformOut = m.platformIn.String(), m.platformOut.String()
	}
	return out
}

func (m *measures) circulatingDelta() *big.Int {
	if m.missingSplit {
		return nil
	}
	v := new(big.Int).Sub(&m.issued, &m.reclaimed)
	return v.Sub(v, &m.platformIn).Add(v, &m.platformOut)
}

func zeroMetrics() Metrics { return (&measures{}).wire() }

func decimal(value string) (*big.Int, error) {
	if len(value) == 0 || len(value) > 64 || len(value) > 1 && value[0] == '0' {
		return nil, ErrInvariant
	}
	for _, r := range value {
		if r < '0' || r > '9' {
			return nil, ErrInvariant
		}
	}
	n, ok := new(big.Int).SetString(value, 10)
	if !ok {
		return nil, ErrInvariant
	}
	return n, nil
}

const measureColumns = "issued,reclaimed,user_income,user_expense,internal_transfer,platform_in,platform_out,operation_count"

type storedMeasures struct {
	base    [5]string
	in, out sql.NullString
	count   int64
}

func (s *storedMeasures) dest(keys ...any) []any {
	return append(keys, &s.base[0], &s.base[1], &s.base[2], &s.base[3], &s.base[4], &s.in, &s.out, &s.count)
}

func (s *storedMeasures) decode() (*measures, error) {
	if s.count < 0 || s.in.Valid != s.out.Valid {
		return nil, ErrInvariant
	}
	m := &measures{count: s.count, missingSplit: !s.in.Valid}
	values := s.base[:]
	if s.in.Valid {
		values = append(values, s.in.String, s.out.String)
	}
	fields := m.amounts()
	for i, value := range values {
		n, err := decimal(value)
		if err != nil {
			return nil, err
		}
		fields[i].Set(n)
	}
	return m, nil
}

func validAsset(a ledger.Asset) bool {
	for _, asset := range ledger.Assets() {
		if a == asset {
			return true
		}
	}
	return false
}

type posting struct {
	asset ledger.Asset
	kind  string
	delta *big.Int
}

func classifyPostings(kind ledger.Kind, entries []posting) (map[ledger.Asset]*measures, error) {
	type totals struct{ external, positive, negative, income, expense, conservation, platformIn, platformOut big.Int }
	assets := map[ledger.Asset]*totals{}
	for _, e := range entries {
		if !validAsset(e.asset) || e.delta == nil {
			return nil, ErrInvariant
		}
		if _, err := db.SM128FromBig(e.delta); err != nil {
			return nil, ErrInvariant
		}
		if e.asset.IsActivity() && new(big.Int).Mod(e.delta, big.NewInt(1000)).Sign() != 0 {
			return nil, ErrInvariant
		}
		t := assets[e.asset]
		if t == nil {
			t = &totals{}
			assets[e.asset] = t
		}
		t.conservation.Add(&t.conservation, e.delta)
		if e.kind == "external" {
			t.external.Add(&t.external, e.delta)
			continue
		}
		if e.kind != "user" && e.kind != "pool" && e.kind != "platform" && e.kind != "reserve" {
			return nil, ErrInvariant
		}
		if e.delta.Sign() > 0 {
			t.positive.Add(&t.positive, e.delta)
		} else {
			t.negative.Sub(&t.negative, e.delta)
		}
		if e.kind == "user" {
			if e.delta.Sign() > 0 {
				t.income.Add(&t.income, e.delta)
			} else {
				t.expense.Sub(&t.expense, e.delta)
			}
		} else if e.kind == "platform" {
			if e.delta.Sign() > 0 {
				t.platformIn.Add(&t.platformIn, e.delta)
			} else {
				t.platformOut.Sub(&t.platformOut, e.delta)
			}
		}
	}
	out := map[ledger.Asset]*measures{}
	for asset, t := range assets {
		if t.conservation.Sign() != 0 {
			return nil, ErrInvariant
		}
		m := &measures{count: 1}
		m.income.Set(&t.income)
		m.expense.Set(&t.expense)
		m.platformIn.Set(&t.platformIn)
		m.platformOut.Set(&t.platformOut)
		// A single clearing posting nets two independent flows. In these
		// settlements all escrow debits retire tickets, while all credits
		// pay prizes and cuts. Older settlements kept tickets on platform.
		if kind == ledger.KindFishingPayout || kind == ledger.KindBlackjackPayout {
			m.issued.Set(&t.positive)
			m.reclaimed.Set(&t.negative)
			out[asset] = m
			continue
		}
		if t.external.Sign() < 0 {
			m.issued.Neg(&t.external)
		} else {
			m.reclaimed.Set(&t.external)
		}
		if t.positive.Cmp(&t.negative) < 0 {
			m.transfer.Set(&t.positive)
		} else {
			m.transfer.Set(&t.negative)
		}
		out[asset] = m
	}
	return out, nil
}

func bucketStart(at int64, offset int, seconds int64) int64 {
	shifted := at + int64(offset)*60
	q := shifted / seconds
	if shifted%seconds < 0 {
		q--
	}
	return q*seconds - int64(offset)*60
}

// Holds and the final settlement account share a ledger kind. Only the
// permanent account, which is never pruned, takes credits out of circulation.
func reserveAccount(kind, code string) bool { return kind == "platform" && code != "platform" }
