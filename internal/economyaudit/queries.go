package economyaudit

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func sumDimensions(values map[dimension]*measures) (*measures, error) {
	total := &measures{}
	for _, value := range values {
		if err := total.add(value); err != nil {
			return nil, err
		}
	}
	return total, nil
}

func addDimension(out map[dimension]*measures, d dimension, m *measures) error {
	if m == nil {
		return nil
	}
	if out[d] == nil {
		out[d] = &measures{}
	}
	return out[d].add(m)
}

func (item movement) matches(f Filter) bool {
	return item.at >= f.From && item.at < f.To && item.amounts[f.Asset] != nil &&
		(f.Kind == "" || f.Kind == item.dim.kind) && (f.Channel == "" || f.Channel == item.dim.channel)
}

// An aligned stored range may use hour/day totals. Partial edges read raw
// rows only through the persisted checkpoint. Add each live movement once.
func rangeMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter) (map[dimension]*measures, error) {
	tail := c.tail
	c.last -= int64(len(tail))
	c.tail = nil
	values, err := storedRangeMeasures(ctx, tx, c, f)
	if err != nil {
		return nil, err
	}
	for _, item := range tail {
		if item.matches(f) {
			if err := addDimension(values, item.dim, item.amounts[f.Asset]); err != nil {
				return nil, err
			}
		}
	}
	return values, nil
}

// storedRangeMeasures uses complete daily aggregates for long ranges, then complete
// hourly aggregates and immutable entries for the partial edge hours.
func storedRangeMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter) (map[dimension]*measures, error) {
	out := map[dimension]*measures{}
	if f.From >= f.To {
		return out, nil
	}
	firstDay := bucketStart(f.From, c.offset, 86400)
	if firstDay < f.From {
		firstDay += 86400
	}
	lastDay := bucketStart(f.To, c.offset, 86400)
	if firstDay < lastDay {
		if err := aggregateMeasures(ctx, tx, c, f, "day", firstDay, lastDay, out); err != nil {
			return nil, err
		}
		for _, bounds := range [][2]int64{{f.From, firstDay}, {lastDay, f.To}} {
			part := f
			part.From, part.To = bounds[0], bounds[1]
			values, err := storedRangeMeasures(ctx, tx, c, part)
			if err != nil {
				return nil, err
			}
			for d, m := range values {
				if err := addDimension(out, d, m); err != nil {
					return nil, err
				}
			}
		}
		return out, nil
	}
	first := bucketStart(f.From, c.offset, 3600)
	if first < f.From {
		first += 3600
	}
	last := bucketStart(f.To, c.offset, 3600)
	if first < last {
		if err := aggregateMeasures(ctx, tx, c, f, "hour", first, last, out); err != nil {
			return nil, err
		}
	}
	if first >= last {
		return out, edgeMeasures(ctx, tx, c, f, f.From, f.To, out)
	}
	if err := edgeMeasures(ctx, tx, c, f, f.From, first, out); err != nil {
		return nil, err
	}
	if err := edgeMeasures(ctx, tx, c, f, last, f.To, out); err != nil {
		return nil, err
	}
	return out, nil
}

func aggregateMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter, bucket string, from, to int64, out map[dimension]*measures) error {
	query := `SELECT kind,source_type,channel,` + measureColumns + ` FROM economy_audit_buckets WHERE asset_type=? AND bucket=? AND bucket_start>=? AND bucket_start<? AND offset_minutes=?`
	args := []any{string(f.Asset), bucket, from, to, c.offset}
	if f.Kind != "" {
		query += ` AND kind=?`
		args = append(args, f.Kind)
	}
	if f.Channel != "" {
		query += ` AND channel=?`
		args = append(args, f.Channel)
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var d dimension
		var raw storedMeasures
		if err := rows.Scan(raw.dest(&d.kind, &d.source, &d.channel)...); err != nil {
			return err
		}
		m, err := raw.decode()
		if err != nil {
			return err
		}
		if err := addDimension(out, d, m); err != nil {
			return err
		}
	}
	return rows.Err()
}

func trendWindow(c checkpoint, f Filter) (start, step int64, valid bool) {
	step, limit := int64(3600), int64(744)
	if f.Bucket == "day" {
		step, limit = 86400, 366
	}
	start = bucketStart(f.From, c.offset, step)
	last := bucketStart(f.To-1, c.offset, step)
	return start, step, (last-start)/step+1 <= limit
}

// Read complete series buckets together. Only partial edge buckets need the
// immutable-entry path; a long series must not repeat the same range query for
// each of its hundreds of points.
func seriesMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter, start, step int64, totals map[dimension]*measures) ([]Point, error) {
	points := make([]Point, 0, (f.To-start-1)/step+1)
	values := make([]measures, 0, cap(points))
	first, last := start, bucketStart(f.To, c.offset, step)
	if first < f.From {
		first += step
	}
	for at := start; at < f.To; at += step {
		points = append(points, Point{Start: max(f.From, at), End: min(f.To, at+step)})
		values = append(values, measures{})
	}
	// The overview needs both time and business totals. Fold the same rows
	// into both so one refresh has a single snapshot and reads each edge once.
	add := func(at int64, d dimension, m *measures) error {
		if totals != nil {
			if err := addDimension(totals, d, m); err != nil {
				return err
			}
		}
		return values[(at-start)/step].add(m)
	}
	if first < last {
		query := `SELECT bucket_start,kind,source_type,channel,` + measureColumns + `
FROM economy_audit_buckets WHERE asset_type=? AND bucket=? AND bucket_start>=? AND bucket_start<? AND offset_minutes=?`
		args := []any{string(f.Asset), f.Bucket, first, last, c.offset}
		if f.Kind != "" {
			query += ` AND kind=?`
			args = append(args, f.Kind)
		}
		if f.Channel != "" {
			query += ` AND channel=?`
			args = append(args, f.Channel)
		}
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var at int64
			var d dimension
			var raw storedMeasures
			if err := rows.Scan(raw.dest(&at, &d.kind, &d.source, &d.channel)...); err != nil {
				rows.Close()
				return nil, err
			}
			m, err := raw.decode()
			if err == nil {
				err = add(at, d, m)
			}
			if err != nil {
				rows.Close()
				return nil, err
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	// Partial buckets below already use rangeMeasures, which includes the tail.
	for _, item := range c.tail {
		if item.at >= first && item.at < last && item.matches(f) {
			if err := add(item.at, item.dim, item.amounts[f.Asset]); err != nil {
				return nil, err
			}
		}
	}
	for i := range points {
		at := start + int64(i)*step
		if at < first || at >= last {
			part := f
			part.From, part.To = points[i].Start, points[i].End
			partial, err := rangeMeasures(ctx, tx, c, part)
			if err != nil {
				return nil, err
			}
			for d, m := range partial {
				if err := add(at, d, m); err != nil {
					return nil, err
				}
			}
		}
		points[i].Metrics = values[i].wire()
	}
	return points, nil
}

const edgeCountQuery = `SELECT count(*),count(CASE WHEN created_at>=? AND created_at<? THEN 1 END)
FROM credit_operation_assets
WHERE asset_type=? AND created_at>=? AND created_at<? AND ledger_seq<=?`

func edgeMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter, from, to int64, out map[dimension]*measures) error {
	if from >= to {
		return nil
	}
	if to <= aggregateBoundary(c) {
		return aggregateMeasures(ctx, tx, c, f, "hour", bucketStart(from, c.offset, 3600), bucketStart(to-1, c.offset, 3600)+3600, out)
	}
	hourFrom := bucketStart(from, c.offset, 3600)
	hourTo := hourFrom + 3600
	if to > hourTo {
		if err := edgeMeasures(ctx, tx, c, f, from, hourTo, out); err != nil {
			return err
		}
		return edgeMeasures(ctx, tx, c, f, hourTo, to, out)
	}

	// Count from the covering time index before loading operation and entry
	// records. A mostly selected hour is cheaper as its aggregate minus the
	// smaller excluded portion, particularly for the current unfinished hour.
	var total, selected int64
	err := tx.QueryRowContext(ctx, edgeCountQuery, from, to, string(f.Asset), hourFrom, hourTo, c.last).Scan(&total, &selected)
	if err != nil {
		return err
	}
	if selected == 0 {
		return nil
	}
	if selected == total {
		return aggregateMeasures(ctx, tx, c, f, "hour", hourFrom, hourTo, out)
	}
	if selected <= total-selected {
		return rawEdgeMeasures(ctx, tx, c, f, from, to, out)
	}
	whole, excluded := map[dimension]*measures{}, map[dimension]*measures{}
	if err := aggregateMeasures(ctx, tx, c, f, "hour", hourFrom, hourTo, whole); err != nil {
		return err
	}
	if err := rawEdgeMeasures(ctx, tx, c, f, hourFrom, from, excluded); err != nil {
		return err
	}
	if err := rawEdgeMeasures(ctx, tx, c, f, to, hourTo, excluded); err != nil {
		return err
	}
	for d, amount := range excluded {
		value := whole[d]
		if value == nil {
			return ErrInvariant
		}
		if err := value.subtract(amount); err != nil {
			return err
		}
		if value.count == 0 {
			delete(whole, d)
		}
	}
	for d, amount := range whole {
		if err := addDimension(out, d, amount); err != nil {
			return err
		}
	}
	return nil
}

func rawEdgeMeasures(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter, from, to int64, out map[dimension]*measures) error {
	if from >= to {
		return nil
	}
	afterAt, after := from, int64(0)
	for {
		query := `WITH page AS MATERIALIZED (
SELECT o.id,o.ledger_seq,o.kind,o.source_type,o.source_id,o.created_at
FROM credit_operation_assets p CROSS JOIN credit_operations o ON o.ledger_seq=p.ledger_seq
WHERE p.asset_type=? AND (p.created_at,p.ledger_seq)>(?,?) AND p.created_at<? AND p.ledger_seq<=?`
		args := []any{string(f.Asset), afterAt, after, to, c.last}
		if f.Kind != "" {
			query += ` AND p.kind=?`
			args = append(args, f.Kind)
		}
		query += operationChannelCondition(f, "o.source_id")
		query += ` ORDER BY p.created_at,p.ledger_seq LIMIT 100
)
SELECT id,ledger_seq,kind,source_type,source_id,created_at FROM page ORDER BY created_at,ledger_seq`
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		batch := []operation{}
		for rows.Next() {
			var o operation
			if err := rows.Scan(&o.id, &o.seq, &o.kind, &o.source, &o.sourceID, &o.at); err != nil {
				rows.Close()
				return err
			}
			batch = append(batch, o)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		amounts, err := operationMeasuresBatch(ctx, tx, batch)
		if err != nil {
			return err
		}
		for _, o := range batch {
			classification := ledger.ClassifyForAudit(ledger.Kind(o.kind), o.sourceID)
			if err := addDimension(out, dimension{o.kind, o.source, classification.Channel}, amounts[o.id][f.Asset]); err != nil {
				return err
			}
			afterAt, after = o.at, o.seq
		}
		if len(batch) < batchSize {
			return nil
		}
	}
}

// column is an internal SQL identifier, never a caller-supplied field name.
func operationChannelCondition(f Filter, column string) string {
	if f.Channel == "" {
		return ""
	}
	switch ledger.Kind(f.Kind) {
	case ledger.KindDuelQueueReserve, ledger.KindDuelQueueRelease, ledger.KindDuelSessionStart, ledger.KindDuelTerminal, ledger.KindAITicket, ledger.KindAITerminal:
		bidding := fmt.Sprintf("(substr(%s,1,4)='bid_' OR substr(%s,1,5)='bidq_')", column, column)
		likes := fmt.Sprintf("(substr(%s,1,4)='lik_' OR substr(%s,1,5)='likq_')", column, column)
		gwent := fmt.Sprintf("(substr(%s,1,4)='gwt_' OR substr(%s,1,5)='gwtq_')", column, column)
		if ledger.Kind(f.Kind) == ledger.KindAITicket || ledger.Kind(f.Kind) == ledger.KindAITerminal {
			// AI entries use session IDs, never queue IDs. Match the exact
			// base64url body accepted by ClassifyForAudit for these kinds.
			session := func(prefix string) string {
				return fmt.Sprintf("(substr(%[1]s,1,4)='%[2]s' AND length(%[1]s)=26 AND substr(%[1]s,5) NOT GLOB '*[^a-zA-Z0-9_-]*' AND substr(%[1]s,26,1) IN ('A','Q','g','w'))", column, prefix)
			}
			bidding, likes, gwent = session("bid_"), session("lik_"), session("gwt_")
		}
		switch f.Channel {
		case "bidding":
			return " AND " + bidding
		case "likes":
			return " AND " + likes
		case "gwent":
			return " AND " + gwent
		case "unclassified":
			return " AND NOT (" + bidding + " OR " + likes + " OR " + gwent + ")"
		default:
			return " AND 0"
		}
	default:
		if ledger.ClassifyForAudit(ledger.Kind(f.Kind), "").Channel != f.Channel {
			return " AND 0"
		}
		return ""
	}
}

func allTimeMeasures(ctx context.Context, tx *sql.Tx, asset ledger.Asset, c checkpoint) (*measures, error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+measureColumns+` FROM economy_audit_buckets WHERE asset_type=? AND bucket='day' AND offset_minutes=?`, string(asset), c.offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	total := &measures{}
	for rows.Next() {
		var raw storedMeasures
		if err := rows.Scan(raw.dest()...); err != nil {
			return nil, err
		}
		m, err := raw.decode()
		if err != nil {
			return nil, err
		}
		if err := total.add(m); err != nil {
			return nil, err
		}
	}
	for _, item := range c.tail {
		if m := item.amounts[asset]; m != nil {
			if err := total.add(m); err != nil {
				return nil, err
			}
		}
	}
	return total, rows.Err()
}

func inventoryTx(ctx context.Context, tx *sql.Tx, asset ledger.Asset) (Inventory, WalletDistribution, error) {
	rows, err := tx.QueryContext(ctx, `SELECT kind,COALESCE(code,''),balance_sign,balance_mag FROM credit_accounts WHERE asset_type=? AND balance_sign<>0`, string(asset))
	if err != nil {
		return Inventory{}, WalletDistribution{}, err
	}
	defer rows.Close()
	var positive, negative [4]big.Int
	var positiveWallets []db.U128
	var negativeWallets int
	for rows.Next() {
		var kind, code string
		var sign int
		var raw []byte
		if err := rows.Scan(&kind, &code, &sign, &raw); err != nil {
			return Inventory{}, WalletDistribution{}, err
		}
		amount, err := db.NewSM128(sign, raw)
		if err != nil {
			return Inventory{}, WalletDistribution{}, ErrInvariant
		}
		if asset.IsActivity() && new(big.Int).Mod(amount.Big(), big.NewInt(1000)).Sign() != 0 {
			return Inventory{}, WalletDistribution{}, ErrInvariant
		}
		if kind == "external" {
			continue
		}
		var group int
		switch kind {
		case "user":
			group = 0
			if sign > 0 {
				positiveWallets = append(positiveWallets, amount.Mag)
			} else {
				negativeWallets++
			}
		case "pool":
			group = 2
		case "platform":
			group = 3
			if reserveAccount(kind, code) {
				group = 1
			}
		default:
			return Inventory{}, WalletDistribution{}, ErrInvariant
		}
		if sign < 0 {
			negative[group].Sub(&negative[group], amount.Big())
		} else {
			positive[group].Add(&positive[group], amount.Big())
		}
	}
	if err := rows.Err(); err != nil {
		return Inventory{}, WalletDistribution{}, err
	}
	net := new(big.Int)
	for i := range positive {
		net.Add(net, &positive[i])
		net.Sub(net, &negative[i])
	}
	circulating := new(big.Int).Sub(net, &positive[3])
	circulating.Add(circulating, &negative[3])
	return Inventory{
		UserAvailable: positive[0].String(), Frozen: positive[1].String(), Pools: positive[2].String(), Platform: positive[3].String(),
		NegativeUsers: negative[0].String(), NegativeFrozen: negative[1].String(), NegativePools: negative[2].String(), NegativePlatform: negative[3].String(),
		Net: net.String(), CirculatingNet: circulating.String(),
	}, walletDistribution(positiveWallets, negativeWallets), nil
}

// Keep just the 16-byte magnitudes from the existing inventory scan. No
// second ledger scan or persistent per-account analytics are needed. Nearest
// rank preserves the original milliunit and integer-only activity currencies.
func walletDistribution(positive []db.U128, negative int) WalletDistribution {
	n := len(positive)
	out := WalletDistribution{Positive: strconv.Itoa(n), Negative: strconv.Itoa(negative), P50: "0", TopCount: "0", TopAmount: "0"}
	if n == 0 {
		return out
	}
	sort.Slice(positive, func(i, j int) bool { return bytes.Compare(positive[i][:], positive[j][:]) < 0 })
	out.P50 = positive[(n-1)/2].Big().String()
	count := (n + 99) / 100
	amount := new(big.Int)
	for _, b := range positive[n-count:] {
		amount.Add(amount, b.Big())
	}
	out.TopCount, out.TopAmount = strconv.Itoa(count), amount.String()
	return out
}

// Compare adjacent, equally long, fully observed intervals. Never pad a
// missing beginning or round an older partial hour into a neighboring period.
func precedingInterval(ctx context.Context, tx *sql.Tx, c checkpoint, f Filter, now int64) (*Comparison, error) {
	from := f.From - (f.To - f.From)
	if !c.started.Valid || from < c.started.Int64 || f.To > now+1 || f.To-f.From > 366*86400 {
		return nil, nil
	}
	f.From, f.To, f.rangeAdjusted = from, f.From, false
	if historicalRange(c, f).rangeAdjusted {
		return nil, nil
	}
	items, err := rangeMeasures(ctx, tx, c, f)
	if err != nil {
		return nil, err
	}
	total, err := sumDimensions(items)
	if err != nil {
		return nil, err
	}
	return &Comparison{From: f.From, To: f.To, Flows: total.wire(), Channels: channelsWire(items)}, nil
}

func channelsWire(values map[dimension]*measures) []Channel {
	out := make([]Channel, 0, len(values))
	for d, m := range values {
		out = append(out, Channel{d.kind, d.source, d.channel, d.channel != "unclassified", m.wire()})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Channel != b.Channel {
			return a.Channel < b.Channel
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		return a.SourceType < b.SourceType
	})
	return out
}

// Only platform changes made for this purpose have administrator-visible
// notes. Reasons from user adjustments or unrelated operations stay private.
func readFundingNotes(ctx context.Context, tx *sql.Tx, ops []Operation) error {
	ids := make([]any, 0, len(ops))
	byID := make(map[string]*Operation)
	for i := range ops {
		o := &ops[i]
		if o.Classification.Channel != "treasury" && o.Kind != string(ledger.KindCharityRetirement) {
			continue
		}
		ids = append(ids, o.ID)
		byID[o.ID] = o
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,COALESCE(reason,''),COALESCE(actor_user_id,0)
FROM credit_operations WHERE id IN (?`+strings.Repeat(",?", len(ids)-1)+")", ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, reason string
		var actor int64
		if err := rows.Scan(&id, &reason, &actor); err != nil {
			return err
		}
		o := byID[id]
		o.Note = reason
		if actor > 0 {
			o.AdminID = strconv.FormatInt(actor, 10)
		}
	}
	return rows.Err()
}

// readOperationEntriesBatch keeps the immutable entry lookup bounded while
// avoiding one query per operation in the administrator ledger view.
func readOperationEntriesBatch(ctx context.Context, tx *sql.Tx, ids []string) (map[string][]OperationEntry, error) {
	out := make(map[string][]OperationEntry, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, 0, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args = append(args, id)
	}
	query := `SELECT e.operation_id,e.asset_type,e.account_kind_snapshot,a.user_id,a.code,COALESCE(p.pool_type,''),e.delta_sign,e.delta_mag
FROM credit_entries e LEFT JOIN credit_accounts a ON a.id=e.account_id
LEFT JOIN shared_pools p ON e.account_kind_snapshot='pool' AND p.account_id=e.account_id
WHERE e.operation_id IN (` + strings.Join(placeholders, ",") + `) ORDER BY e.operation_id,e.line_no`
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var e OperationEntry
		var user sql.NullInt64
		var code sql.NullString
		var sign int
		var raw []byte
		if err := rows.Scan(&id, &e.Asset, &e.AccountKind, &user, &code, &e.PoolType, &sign, &raw); err != nil {
			return nil, err
		}
		amount, err := db.NewSM128(sign, raw)
		if err != nil || !validAsset(e.Asset) {
			return nil, ErrInvariant
		}
		if e.Asset.IsActivity() && new(big.Int).Mod(amount.Big(), big.NewInt(1000)).Sign() != 0 {
			return nil, ErrInvariant
		}
		e.Delta = amount.Big().String()
		e.Reserve = reserveAccount(e.AccountKind, code.String)
		if user.Valid {
			value := strconv.FormatInt(user.Int64, 10)
			e.UserID = &value
		}
		entries := out[id]
		if len(entries) >= 256 {
			return nil, ErrInvariant
		}
		out[id] = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, rows.Close()
}
