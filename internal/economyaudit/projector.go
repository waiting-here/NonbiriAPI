package economyaudit

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

type checkpoint struct {
	// Only set on read snapshots. The last len(tail) movements have been
	// projected in memory and must not also be read from stored buckets.
	tail                []movement
	last, head, unknown int64
	detailsBefore       int64
	first, started      sql.NullInt64
	offset              int
	opening             bool
}

type operation struct {
	id, kind, source, sourceID string
	seq, at                    int64
}
type dimension struct{ kind, source, channel string }

func readCheckpoint(ctx context.Context, tx *sql.Tx) (checkpoint, error) {
	var c checkpoint
	var offset sql.NullInt64
	err := tx.QueryRowContext(ctx, `SELECT last_ledger_seq,first_ledger_seq,first_occurred_at,offset_minutes,unclassified_operations,opening_known FROM economy_audit_checkpoint WHERE id=1`).Scan(&c.last, &c.first, &c.started, &offset, &c.unknown, &c.opening)
	if err != nil {
		return c, err
	}
	if err = tx.QueryRowContext(ctx, `SELECT last_ledger_seq FROM credit_capacity WHERE id=1`).Scan(&c.head); err != nil {
		return c, err
	}
	resolved, err := db.ResolveSiteTimezoneTx(ctx, tx)
	if err != nil {
		return c, err
	}
	if offset.Valid && int(offset.Int64) != resolved {
		return c, ErrInvariant
	}
	c.offset = resolved
	if c.last < 0 || c.last > c.head || c.unknown < 0 || c.unknown > c.last {
		return c, ErrInvariant
	}
	through, before, _, err := db.LedgerCompactionState(ctx, tx)
	if err != nil {
		return c, err
	}
	if through > c.last {
		return c, ErrInvariant
	}
	c.detailsBefore = before
	return c, nil
}

func operationsAfter(ctx context.Context, tx *sql.Tx, after, head int64) ([]operation, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,ledger_seq,kind,source_type,source_id,created_at FROM credit_operations WHERE ledger_seq>? AND ledger_seq<=? ORDER BY ledger_seq LIMIT ?`, after, head, batchSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation{}
	for rows.Next() {
		var o operation
		if err := rows.Scan(&o.id, &o.seq, &o.kind, &o.source, &o.sourceID, &o.at); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// Read all assets together so batching never weakens per-operation conservation.
func operationMeasuresBatch(ctx context.Context, tx *sql.Tx, operations []operation) (map[string]map[ledger.Asset]*measures, error) {
	out := make(map[string]map[ledger.Asset]*measures, len(operations))
	if len(operations) == 0 {
		return out, nil
	}
	if len(operations) > batchSize {
		return nil, ErrInvariant
	}
	marks, args := make([]string, len(operations)), make([]any, len(operations))
	for i, o := range operations {
		marks[i], args[i] = "?", o.id
	}
	rows, err := tx.QueryContext(ctx, `SELECT e.operation_id,e.asset_type,e.account_kind_snapshot,e.delta_sign,e.delta_mag,a.code
FROM credit_entries e LEFT JOIN credit_accounts a ON e.account_kind_snapshot='platform' AND a.id=e.account_id
WHERE e.operation_id IN (`+strings.Join(marks, ",")+`) ORDER BY e.operation_id,e.line_no`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := make(map[string][]posting, len(operations))
	for rows.Next() {
		var id string
		var e posting
		var sign int
		var raw []byte
		var code sql.NullString
		if err := rows.Scan(&id, &e.asset, &e.kind, &sign, &raw, &code); err != nil {
			return nil, err
		}
		if reserveAccount(e.kind, code.String) {
			e.kind = "reserve"
		}
		amount, err := db.NewSM128(sign, raw)
		if err != nil {
			return nil, ErrInvariant
		}
		e.delta = amount.Big()
		entries[id] = append(entries[id], e)
		if len(entries[id]) > 256 {
			return nil, ErrInvariant
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, o := range operations {
		amounts, err := classifyPostings(ledger.Kind(o.kind), entries[o.id])
		if err != nil {
			return nil, err
		}
		out[o.id] = amounts
	}
	return out, nil
}

type movement struct {
	seq, at int64
	dim     dimension
	amounts map[ledger.Asset]*measures
}

// The background writer and live reads use exactly the same checked sequence,
// per-asset conservation rules and operation classification.
func projectBatch(ctx context.Context, tx *sql.Tx, c *checkpoint) ([]movement, error) {
	operations, err := operationsAfter(ctx, tx, c.last, c.head)
	if err != nil {
		return nil, err
	}
	if int64(len(operations)) != min(c.head-c.last, batchSize) {
		return nil, ErrInvariant
	}
	batch, err := operationMeasuresBatch(ctx, tx, operations)
	if err != nil {
		return nil, err
	}
	items := make([]movement, 0, len(operations))
	for _, o := range operations {
		if o.seq != c.last+1 || o.at < 0 || o.at > maxUnix {
			return nil, ErrInvariant
		}
		classification := ledger.ClassifyForAudit(ledger.Kind(o.kind), o.sourceID)
		if !classification.Known {
			c.unknown++
		}
		items = append(items, movement{o.seq, o.at, dimension{o.kind, o.source, classification.Channel}, batch[o.id]})
		if !c.first.Valid {
			c.first = sql.NullInt64{Int64: o.seq, Valid: true}
		}
		if !c.started.Valid || o.at < c.started.Int64 {
			c.started = sql.NullInt64{Int64: o.at, Valid: true}
		}
		c.last = o.seq
	}
	return items, nil
}

// AdvanceTx projects at most one bounded batch within the caller's transaction.
// Inventory must only be read with ready=true in this same transaction.
func AdvanceTx(ctx context.Context, tx *sql.Tx, now int64) (bool, error) {
	if ctx == nil || tx == nil || now < 0 || now > maxUnix {
		return false, ErrInvalid
	}
	c, err := readCheckpoint(ctx, tx)
	if err != nil {
		return false, err
	}
	if c.last == c.head {
		return true, nil
	}
	if c.last == 0 {
		if err := db.FreezeSiteTimezoneTx(ctx, tx, now); err != nil {
			return false, err
		}
	}
	previous := c.last
	batch, err := projectBatch(ctx, tx, &c)
	if err != nil {
		return false, err
	}
	buckets, err := groupBuckets(batch, c.offset)
	if err != nil {
		return false, err
	}
	for key, update := range buckets {
		if err := addBucket(ctx, tx, key, c.offset, update); err != nil {
			return false, err
		}
	}
	result, err := tx.ExecContext(ctx, `UPDATE economy_audit_checkpoint SET last_ledger_seq=?,first_ledger_seq=?,first_occurred_at=?,offset_minutes=?,unclassified_operations=?,updated_at=? WHERE id=1 AND last_ledger_seq=?`, c.last, c.first.Int64, c.started.Int64, c.offset, c.unknown, now, previous)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		return false, ErrInvariant
	}
	return c.last == c.head, nil
}

type bucketKey struct {
	asset  ledger.Asset
	dim    dimension
	bucket string
	start  int64
}

type bucketUpdate struct {
	first, last int64
	delta       measures
}

// A hundred operations in the same hour and channel need two bucket updates,
// not a read and write of the same two rows for every individual operation.
func groupBuckets(items []movement, offset int) (map[bucketKey]*bucketUpdate, error) {
	out := make(map[bucketKey]*bucketUpdate)
	for _, item := range items {
		for asset, m := range item.amounts {
			for _, span := range []struct {
				name    string
				seconds int64
			}{{"hour", 3600}, {"day", 86400}} {
				key := bucketKey{asset, item.dim, span.name, bucketStart(item.at, offset, span.seconds)}
				u := out[key]
				if u == nil {
					u = &bucketUpdate{first: item.seq}
					out[key] = u
				}
				if err := u.delta.add(m); err != nil {
					return nil, err
				}
				u.last = item.seq
			}
		}
	}
	return out, nil
}

func addBucket(ctx context.Context, tx *sql.Tx, k bucketKey, offset int, u *bucketUpdate) error {
	key := []any{string(k.asset), k.dim.kind, k.dim.source, k.dim.channel, k.bucket, k.start, offset}
	var raw storedMeasures
	var first, last int64
	err := tx.QueryRowContext(ctx, `SELECT `+measureColumns+`,first_ledger_seq,last_ledger_seq FROM economy_audit_buckets
WHERE asset_type=? AND kind=? AND source_type=? AND channel=? AND bucket=? AND bucket_start=? AND offset_minutes=?`, key...).Scan(append(raw.dest(), &first, &last)...)
	current := &u.delta
	if errors.Is(err, sql.ErrNoRows) {
		first = u.first
	} else if err != nil {
		return err
	} else {
		if last >= u.first {
			return ErrInvariant
		}
		current, err = raw.decode()
		if err != nil {
			return err
		}
		if err := current.add(&u.delta); err != nil {
			return err
		}
	}
	var in, out any
	if !current.missingSplit {
		in, out = current.platformIn.String(), current.platformOut.String()
	}
	args := append(key, current.issued.String(), current.reclaimed.String(), current.income.String(), current.expense.String(), current.transfer.String(), in, out, current.count, first, u.last)
	_, err = tx.ExecContext(ctx, `INSERT INTO economy_audit_buckets(asset_type,kind,source_type,channel,bucket,bucket_start,offset_minutes,`+measureColumns+`,first_ledger_seq,last_ledger_seq)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(asset_type,kind,source_type,channel,bucket,bucket_start,offset_minutes)
DO UPDATE SET issued=excluded.issued,reclaimed=excluded.reclaimed,user_income=excluded.user_income,user_expense=excluded.user_expense,
internal_transfer=excluded.internal_transfer,platform_in=excluded.platform_in,platform_out=excluded.platform_out,
operation_count=excluded.operation_count,last_ledger_seq=excluded.last_ledger_seq`, args...)
	return err
}

func metadata(c checkpoint, f Filter, now int64) Metadata {
	coverage := Coverage{Status: "complete", OpeningKnown: c.opening, UnclassifiedOperations: strconv.FormatInt(c.unknown, 10)}
	if c.first.Valid {
		value := strconv.FormatInt(c.first.Int64, 10)
		coverage.FirstLedgerSeq = &value
	}
	if c.started.Valid {
		value := c.started.Int64
		coverage.FirstOccurredAt = &value
	}
	if c.last != c.head {
		coverage.Status = "catching_up"
	} else if c.unknown > 0 {
		coverage.Status = "unclassified"
	} else if !c.opening {
		coverage.Status = "opening_unknown"
	}
	return Metadata{DetailRetainedFrom: max(0, now-ledger.DetailRetentionSeconds+1), RangeAdjusted: f.rangeAdjusted, Asset: f.Asset, From: f.From, To: f.To, Unit: "milliunits", Scale: "1000", OffsetMinutes: c.offset, LedgerSeq: strconv.FormatInt(c.head, 10), ProjectedSeq: strconv.FormatInt(c.last, 10), SnapshotAt: now, Coverage: coverage}
}

func aggregateBoundary(c checkpoint) int64 {
	if c.detailsBefore == 0 {
		return 0
	}
	return bucketStart(c.detailsBefore-1, c.offset, 3600) + 3600
}

func historicalRange(c checkpoint, f Filter) Filter {
	before := aggregateBoundary(c)
	if f.From < before {
		from := max(0, bucketStart(f.From, c.offset, 3600))
		f.rangeAdjusted = from != f.From
		f.From = from
	}
	if f.To < before {
		to := bucketStart(f.To-1, c.offset, 3600) + 3600
		f.rangeAdjusted = f.rangeAdjusted || to != f.To
		f.To = to
	}
	return f
}
