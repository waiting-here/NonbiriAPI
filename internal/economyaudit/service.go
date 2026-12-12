package economyaudit

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func New(config Config) (*Service, error) {
	if config.Database == nil || config.ReadDatabase == nil || config.FinalAuth == nil || config.CursorKeys == nil {
		return nil, ErrInvalid
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	return &Service{database: config.Database, readDB: config.ReadDatabase, auth: config.FinalAuth, keys: config.CursorKeys, now: config.Now}, nil
}

func (s *Service) Advance(ctx context.Context) (bool, error) {
	if s.readDB != s.database {
		ready, err := s.projectionReady(ctx)
		if err != nil || ready {
			return ready, err
		}
	}
	tx, err := s.database.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	ready, err := AdvanceTx(ctx, tx, s.now().Unix())
	if err != nil {
		return false, err
	}
	return ready, tx.Commit()
}

// Read watermarks and their invariants in one snapshot. A new ledger entry
// after an empty probe is picked up on the next pass; nonempty passes retain
// the original transaction's authoritative checkpoint and conservation checks.
func (s *Service) projectionReady(ctx context.Context) (bool, error) {
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if now := s.now().Unix(); now < 0 || now > maxUnix {
		return false, ErrInvalid
	}
	c, err := readCheckpoint(ctx, tx)
	return c.last == c.head && err == nil, err
}

func (s *Service) Run(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		batch, cancel := context.WithTimeout(ctx, 2*time.Second)
		ready, err := s.Advance(batch)
		cancel()
		delay := time.Second
		if err != nil {
			delay = 30 * time.Second
		} else if !ready {
			delay = 25 * time.Millisecond
		}
		timer.Reset(delay)
	}
}

func validWord(s string, max int) bool {
	if len(s) == 0 || len(s) > max {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_') {
			return false
		}
	}
	return true
}

func validateFilter(f Filter) error {
	if !validAsset(f.Asset) || f.From < 0 || f.To <= f.From || f.To > maxUnix || f.Bucket != "hour" && f.Bucket != "day" || f.Kind != "" && !validWord(f.Kind, 64) || len(f.Cursor) > 2048 {
		return ErrInvalid
	}
	if f.Related != "" && !db.ValidateOpaqueID(f.Related, "op_") {
		return ErrInvalid
	}
	if f.Channel != "" && (f.Kind == "" || !validWord(f.Channel, 32)) {
		return ErrInvalid
	}
	return nil
}

func (s *Service) read(ctx context.Context, admin int64, f Filter, fn func(context.Context, *sql.Tx, checkpoint, int64) error) error {
	if s == nil || admin <= 0 || validateFilter(f) != nil {
		return ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return readStage(ctx, "connection", err)
	}
	defer tx.Rollback()
	if err := s.auth.AuthorizeAdmin(ctx, tx, admin); err != nil {
		return readStage(ctx, "authorization", err)
	}
	now := s.now().Unix()
	// Authorization, watermarks, aggregates and inventory all use this WAL
	// snapshot. Only the background projector acquires the business writer.
	c, err := readCheckpoint(ctx, tx)
	if err != nil {
		return readStage(ctx, "checkpoint", err)
	}
	if err := fn(ctx, tx, c, now); err != nil {
		return readStage(ctx, "query", err)
	}
	return readStage(ctx, "commit", tx.Commit())
}

type readFailure struct {
	stage string
	err   error
}

func (e *readFailure) Error() string { return "accounting audit " + e.stage + " failed" }
func (e *readFailure) Unwrap() error { return e.err }

func readStage(ctx context.Context, stage string, err error) error {
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	return &readFailure{stage: stage, err: err}
}

// A busy site can create more operations between every pair of background
// passes. Complete one outstanding batch in the same read snapshot as the
// balances. Longer gaps stay with the worker. No checkpoint is written here.
func (s *Service) readTotals(ctx context.Context, admin int64, f Filter, fn func(context.Context, *sql.Tx, checkpoint, int64) error) error {
	return s.read(ctx, admin, f, func(ctx context.Context, tx *sql.Tx, c checkpoint, now int64) error {
		if gap := c.head - c.last; gap > 0 && gap <= batchSize {
			tail, err := projectBatch(ctx, tx, &c)
			if err != nil {
				return err
			}
			c.tail = tail
		}
		return fn(ctx, tx, c, now)
	})
}

func (s *Service) Summary(ctx context.Context, admin int64, f Filter) (Summary, error) {
	out := Summary{Flows: zeroMetrics(), Reconciliation: Reconciliation{Status: "catching_up", Scope: "retained_ledger"}}
	if f.Cursor != "" || f.Related != "" {
		return out, ErrInvalid
	}
	err := s.readTotals(ctx, admin, f, func(ctx context.Context, tx *sql.Tx, c checkpoint, now int64) error {
		f = historicalRange(c, f)
		out.Metadata = metadata(c, f, now)
		if c.last != c.head {
			return nil
		}
		values := map[dimension]*measures{}
		var err error
		if start, step, ok := trendWindow(c, f); ok {
			out.Trend = &Series{Metadata: out.Metadata, Bucket: f.Bucket}
			out.Trend.Data, err = seriesMeasures(ctx, tx, c, f, start, step, values)
		} else {
			// Programmatic summaries may cover more than a year. Keep
			// those bounded by the available daily aggregates.
			values, err = rangeMeasures(ctx, tx, c, f)
		}
		if err != nil {
			return err
		}
		m, err := sumDimensions(values)
		if err != nil {
			return err
		}
		out.Flows = m.wire()
		out.Channels = channelsWire(values)
		// Read only the other credit's channel totals, not a second inventory
		// or a later snapshot. Paper and brushes have no counterpart.
		if f.Kind == "" && (f.Asset == ledger.General || f.Asset == ledger.Game) {
			other := f
			other.Asset = ledger.Game
			if f.Asset == ledger.Game {
				other.Asset = ledger.General
			}
			pair, err := rangeMeasures(ctx, tx, c, other)
			if err != nil {
				return err
			}
			out.Counterpart = &CreditChannels{Asset: other.Asset, Channels: channelsWire(pair)}
		}
		out.Previous, err = precedingInterval(ctx, tx, c, f, now)
		if err != nil {
			return err
		}
		stock, wallets, err := inventoryTx(ctx, tx, f.Asset)
		if err != nil {
			return err
		}
		out.Inventory = &stock
		out.Wallets = &wallets
		all, err := allTimeMeasures(ctx, tx, f.Asset, c)
		if err != nil {
			return err
		}
		ledgerNet := new(big.Int).Sub(&all.issued, &all.reclaimed).String()
		out.Reconciliation.InventoryNet = &stock.Net
		out.Reconciliation.LedgerNet = &ledgerNet
		if !c.opening {
			out.Reconciliation.Status = "opening_unknown"
			return nil
		}
		out.Reconciliation.Status = "matched"
		if circulation := all.circulatingDelta(); stock.Net != ledgerNet || (circulation != nil && circulation.String() != stock.CirculatingNet) {
			out.Reconciliation.Status = "mismatch"
		} else if c.unknown > 0 {
			out.Reconciliation.Status = "unclassified"
		}
		// Interval stock is a net quantity for the whole selected asset, not a
		// channel-filtered balance. Financial categories never rewrite stocks.
		change := m
		if f.Kind != "" {
			interval := f
			interval.Kind = ""
			interval.Channel = ""
			values, err = rangeMeasures(ctx, tx, c, interval)
			if err != nil {
				return err
			}
			change, err = sumDimensions(values)
			if err != nil {
				return err
			}
		}
		// Derive closing stock from all-time totals and later flows. This avoids
		// reading the two sides of the opening edge in separate historical scans.
		after := f
		after.From, after.To = f.To, maxUnix+1
		after.Kind, after.Channel = "", ""
		later, err := rangeMeasures(ctx, tx, c, after)
		if err != nil {
			return err
		}
		tail, err := sumDimensions(later)
		if err != nil {
			return err
		}
		delta := new(big.Int).Sub(&change.issued, &change.reclaimed)
		b := new(big.Int).Sub(&all.issued, &all.reclaimed)
		b.Sub(b, &tail.issued)
		b.Add(b, &tail.reclaimed)
		a := new(big.Int).Sub(b, delta)
		as, bs, ds := a.String(), b.String(), delta.String()
		out.Reconciliation.IntervalOpeningNet = &as
		out.Reconciliation.IntervalClosingNet = &bs
		out.Reconciliation.IntervalNetChange = &ds
		// The same retained movements also reconstruct net wallet stock,
		// including negative balances. A fee transferred to the platform
		// changes that stock without changing the site's total supply.
		closing := new(big.Int).Sub(&all.income, &all.expense)
		closing.Sub(closing, &tail.income).Add(closing, &tail.expense)
		opening := new(big.Int).Sub(closing, &change.income)
		opening.Add(opening, &change.expense)
		wa, wb := opening.String(), closing.String()
		out.Reconciliation.WalletOpeningNet = &wa
		out.Reconciliation.WalletClosingNet = &wb
		// Work backwards from today's known stock. An unrecoverable historical
		// pool split earlier than the requested interval cannot affect it.
		if laterDelta := tail.circulatingDelta(); laterDelta != nil && out.Reconciliation.Status == "matched" {
			current, _ := new(big.Int).SetString(stock.CirculatingNet, 10)
			end := current.Sub(current, laterDelta)
			to := end.String()
			out.Reconciliation.CirculatingClosingNet = &to
			if delta := change.circulatingDelta(); delta != nil {
				from := new(big.Int).Sub(end, delta).String()
				out.Reconciliation.CirculatingOpeningNet = &from
			}
		}
		return nil
	})
	return out, err
}

func (s *Service) Series(ctx context.Context, admin int64, f Filter) (Series, error) {
	out := Series{Bucket: f.Bucket, Data: []Point{}}
	if f.Cursor != "" || f.Related != "" {
		return out, ErrInvalid
	}
	err := s.readTotals(ctx, admin, f, func(ctx context.Context, tx *sql.Tx, c checkpoint, now int64) error {
		f = historicalRange(c, f)
		out.Metadata = metadata(c, f, now)
		start, step, ok := trendWindow(c, f)
		if !ok {
			return ErrInvalid
		}
		if c.last != c.head {
			return nil
		}
		var err error
		out.Data, err = seriesMeasures(ctx, tx, c, f, start, step, nil)
		return err
	})
	return out, err
}

func (s *Service) Channels(ctx context.Context, admin int64, f Filter) (Channels, error) {
	out := Channels{Data: []Channel{}}
	if f.Cursor != "" || f.Related != "" {
		return out, ErrInvalid
	}
	err := s.readTotals(ctx, admin, f, func(ctx context.Context, tx *sql.Tx, c checkpoint, now int64) error {
		f = historicalRange(c, f)
		out.Metadata = metadata(c, f, now)
		if c.last != c.head {
			return nil
		}
		values, err := rangeMeasures(ctx, tx, c, f)
		if err != nil {
			return err
		}
		out.Data = channelsWire(values)
		return nil
	})
	return out, err
}

func (s *Service) Operations(ctx context.Context, admin int64, f Filter) (Operations, error) {
	out := Operations{Data: []Operation{}}
	err := s.read(ctx, admin, f, func(ctx context.Context, tx *sql.Tx, c checkpoint, now int64) error {
		out.Metadata = metadata(c, f, now)
		head, before := c.head, int64(0)
		if f.Cursor != "" {
			var err error
			head, before, err = s.decodeCursor(f.Cursor, admin, f, now)
			if err != nil {
				return err
			}
			if head > c.head {
				return ErrInvalid
			}
		}
		out.AnchorSeq = strconv.FormatInt(head, 10)
		detailFilter := f
		detailFilter.From = max(f.From, now-ledger.DetailRetentionSeconds+1)
		batch, err := readOperationPage(ctx, tx, detailFilter, head, before)
		if err != nil {
			return err
		}
		more := len(batch) > 100
		if more {
			batch = batch[:100]
		}
		ids := make([]string, 0, len(batch))
		for _, o := range batch {
			ids = append(ids, o.id)
		}
		entriesByID, err := readOperationEntriesBatch(ctx, tx, ids)
		if err != nil {
			return err
		}
		for _, o := range batch {
			entries := entriesByID[o.id]
			if len(entries) == 0 {
				return ErrInvariant
			}
			out.Data = append(out.Data, Operation{ID: o.id, LedgerSeq: strconv.FormatInt(o.seq, 10), Kind: o.kind, SourceType: o.source, SourceID: o.sourceID, CreatedAt: o.at, Classification: ledger.ClassifyForAudit(ledger.Kind(o.kind), o.sourceID), Entries: entries})
		}
		if err := readFundingNotes(ctx, tx, out.Data); err != nil {
			return err
		}
		if more {
			token, err := s.encodeCursor(admin, f, now, head, batch[len(batch)-1].seq)
			if err != nil {
				return err
			}
			out.NextCursor = &token
		}
		return nil
	})
	return out, err
}

func cursorOwner(admin int64, f Filter) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d/%s/%d/%d/%s/%s/%s/%s", admin, f.Asset, f.From, f.To, f.Bucket, f.Kind, f.Channel, f.Related)))
	return hex.EncodeToString(sum[:])
}

func (s *Service) cursorKey() ([]byte, error) {
	key, err := s.keys.DeriveGenerationTwoSubkey([]byte("pagination-cursor/v1"))
	if err != nil || len(key) != 32 {
		clear(key)
		return nil, ErrUnavailable
	}
	return key, nil
}

func (s *Service) encodeCursor(admin int64, f Filter, now, head, before int64) (string, error) {
	if now < 0 || now > maxUnix-900 {
		return "", ErrUnavailable
	}
	key, err := s.cursorKey()
	if err != nil {
		return "", err
	}
	defer clear(key)
	return db.EncodePaginationCursorWithDerivedKey(key, "economy-audit/operations", cursorOwner(admin, f), uint64(now+900), []db.CursorAtom{{Kind: db.CursorUint, Uint: uint64(head)}, {Kind: db.CursorUint, Uint: uint64(before)}})
}

func (s *Service) decodeCursor(token string, admin int64, f Filter, now int64) (int64, int64, error) {
	key, err := s.cursorKey()
	if err != nil {
		return 0, 0, err
	}
	defer clear(key)
	value, err := db.DecodePaginationCursorWithDerivedKey(key, token, "economy-audit/operations", cursorOwner(admin, f), uint64(now))
	if err != nil || len(value.Atoms) != 2 || value.Atoms[0].Kind != db.CursorUint || value.Atoms[1].Kind != db.CursorUint || value.Atoms[0].Uint > math.MaxInt64 || value.Atoms[1].Uint == 0 || value.Atoms[1].Uint > value.Atoms[0].Uint {
		return 0, 0, ErrInvalid
	}
	return int64(value.Atoms[0].Uint), int64(value.Atoms[1].Uint), nil
}
