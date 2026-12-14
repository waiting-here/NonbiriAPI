package ranking

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"time"
)

const advanceRows = 512
const chunkRows = 64
const advanceTime = 25 * time.Millisecond

type expiryGroup struct {
	user, at      int64
	board, window string
	delta         *big.Int
	netDelta      [3]*big.Int
	netSeq        [2][]byte
	biddingDelta  *big.Int
	biddingSeq    []byte
	seq           []byte
}

func (g expiryGroup) column() string {
	if g.board == "game_charity" {
		return "charity_expires_at"
	}
	if g.window == "7d" {
		return "profit_7d_expires_at"
	}
	return "profit_30d_expires_at"
}

// AdvanceTx performs bounded work in the caller's transaction. A partial group
// is durable only when that transaction commits. Readers must check ReadyTx;
// totals are changed once per complete logical expiry group, including a group
// that takes several transactions. The wide scratch accumulator cannot
// overflow even if every possible SQLite row holds a maximal contribution.
func AdvanceTx(ctx context.Context, tx *sql.Tx, now int64) (bool, error) {
	return advanceTx(ctx, tx, now, time.Now().Add(advanceTime))
}

// AdvanceOfflineBatchTx uses the same row budget in a stopped database.
// Cold storage can take longer than an online time slice; the caller's
// context bounds the batch and any retries within its exclusive transaction.
func AdvanceOfflineBatchTx(ctx context.Context, tx *sql.Tx, now int64) (bool, error) {
	return advanceTx(ctx, tx, now, time.Time{})
}

func withinAdvanceTime(deadline time.Time) bool {
	return deadline.IsZero() || time.Now().Before(deadline)
}

func advanceTx(ctx context.Context, tx *sql.Tx, now int64, deadline time.Time) (bool, error) {
	if ctx == nil || tx == nil || now < 0 {
		return false, ErrInvalid
	}
	remaining := advanceRows
	ready, used, err := advanceNetRebuild(ctx, tx, remaining, deadline)
	if err != nil || !ready {
		return false, err
	}
	remaining -= used
	for remaining > 0 && withinAdvanceTime(deadline) {
		g, err := nextGroup(ctx, tx, now)
		if errors.Is(err, sql.ErrNoRows) {
			return true, nil
		}
		if err != nil {
			return false, err
		}
		count, err := advanceGroup(ctx, tx, g, min(chunkRows, remaining))
		if err != nil {
			return false, err
		}
		remaining -= max(1, count)
	}
	return ReadyTx(ctx, tx, now)
}

func ReadyTx(ctx context.Context, tx *sql.Tx, now int64) (bool, error) {
	ready, err := netRebuildReady(ctx, tx)
	if err != nil || !ready {
		return false, err
	}
	_, err = nextGroup(ctx, tx, now)
	if errors.Is(err, sql.ErrNoRows) {
		return true, nil
	}
	return false, err
}

func nextGroup(ctx context.Context, tx *sql.Tx, now int64) (expiryGroup, error) {
	var g expiryGroup
	var sign int
	var raw []byte
	var netSigns [3]int
	var netRaw [3][]byte
	var biddingSign int
	var biddingRaw []byte
	for i := range g.netDelta {
		g.netDelta[i] = new(big.Int)
	}
	for i := range g.netSeq {
		g.netSeq[i] = make([]byte, 16)
	}
	g.biddingDelta = new(big.Int)
	g.biddingSeq = make([]byte, 16)
	err := tx.QueryRowContext(ctx, `SELECT user_id,board,window,expires_at,delta_sign,delta_mag,last_seq,net_game_delta_sign,net_game_delta_mag,net_fishing_delta_sign,net_fishing_delta_mag,net_blackjack_delta_sign,net_blackjack_delta_mag,net_fishing_last_seq,net_blackjack_last_seq,net_bidding_delta_sign,net_bidding_delta_mag,net_bidding_last_seq FROM game_rank_expiry_work WHERE id=1`).Scan(&g.user, &g.board, &g.window, &g.at, &sign, &raw, &g.seq, &netSigns[0], &netRaw[0], &netSigns[1], &netRaw[1], &netSigns[2], &netRaw[2], &g.netSeq[0], &g.netSeq[1], &biddingSign, &biddingRaw, &g.biddingSeq)
	if err == nil {
		g.delta = new(big.Int).SetBytes(raw)
		if sign < 0 {
			g.delta.Neg(g.delta)
		}
		for i := range g.netDelta {
			g.netDelta[i].SetBytes(netRaw[i])
			if netSigns[i] < 0 {
				g.netDelta[i].Neg(g.netDelta[i])
			}
		}
		g.biddingDelta.SetBytes(biddingRaw)
		if biddingSign < 0 {
			g.biddingDelta.Neg(g.biddingDelta)
		}
		if g.at > now {
			return expiryGroup{}, ErrCatchingUp
		}
		return g, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return g, err
	}
	// Three index heads bound the search independently of the event population.
	err = tx.QueryRowContext(ctx, `SELECT user_id,board,window,expires_at FROM (
SELECT * FROM (SELECT user_id,'game_charity' AS board,'7d' AS window,charity_expires_at AS expires_at FROM game_rank_events WHERE charity_expires_at<=? ORDER BY charity_expires_at,user_id,seq LIMIT 1)
UNION ALL SELECT * FROM (SELECT user_id,game_key,'7d',profit_7d_expires_at FROM game_rank_events WHERE profit_7d_expires_at<=? ORDER BY profit_7d_expires_at,user_id,game_key,seq LIMIT 1)
UNION ALL SELECT * FROM (SELECT user_id,game_key,'30d',profit_30d_expires_at FROM game_rank_events WHERE profit_30d_expires_at<=? ORDER BY profit_30d_expires_at,user_id,game_key,seq LIMIT 1)
) ORDER BY expires_at,board,window,user_id LIMIT 1`, now, now, now).Scan(&g.user, &g.board, &g.window, &g.at)
	g.delta = new(big.Int)
	g.seq = make([]byte, 16)
	return g, err
}

func advanceGroup(ctx context.Context, tx *sql.Tx, g expiryGroup, limit int) (int, error) {
	column := g.column()
	predicate := column + `=? AND user_id=?`
	args := []any{g.at, g.user}
	if g.board != "game_charity" {
		predicate += ` AND game_key=?`
		args = append(args, g.board)
	}
	value := `1,positive_profit`
	if g.board == "game_charity" {
		value = `loss_sign,loss_mag`
	}
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, `SELECT seq,`+value+`,game_key FROM game_rank_events WHERE `+predicate+` ORDER BY seq LIMIT ?`, args...)
	if err != nil {
		return 0, err
	}
	type item struct {
		seq, mag []byte
		sign     int
		game     string
	}
	items := make([]item, 0, limit)
	for rows.Next() {
		var v item
		if err := rows.Scan(&v.seq, &v.sign, &v.mag, &v.game); err != nil {
			rows.Close()
			return 0, err
		}
		items = append(items, v)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	for _, v := range items {
		amount := new(big.Int).SetBytes(v.mag)
		if v.sign < 0 {
			amount.Neg(amount)
		}
		g.delta.Sub(g.delta, amount)
		if g.board == "game_charity" {
			g.netDelta[0].Add(g.netDelta[0], amount)
			if index := netGameIndex(v.game); index >= 0 {
				g.netDelta[index].Add(g.netDelta[index], amount)
				if amount.Sign() != 0 {
					g.netSeq[index-1] = v.seq
				}
			}
			if v.game == "bidding" {
				applied, err := captureBiddingExpiry(ctx, tx, v.seq)
				if err != nil {
					return 0, err
				}
				if applied && amount.Sign() != 0 {
					g.biddingDelta.Add(g.biddingDelta, amount)
					g.biddingSeq = v.seq
				}
			}
		}
		g.seq = v.seq
		set := column + `=NULL`
		if g.board == "game_charity" {
			set += `,loss_sign=NULL,loss_mag=NULL`
		}
		if _, err := tx.ExecContext(ctx, `UPDATE game_rank_events SET `+set+` WHERE seq=?`, v.seq); err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM game_rank_events WHERE seq=? AND charity_expires_at IS NULL AND profit_7d_expires_at IS NULL AND profit_30d_expires_at IS NULL`, v.seq); err != nil {
			return 0, err
		}
	}
	var more int
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_rank_events WHERE `+predicate+`)`, args[:len(args)-1]...).Scan(&more)
	if err != nil {
		return 0, err
	}
	if more == 0 {
		if err := changeTotal(ctx, tx, g.user, g.board, g.window, g.delta, g.at, 0, g.seq); err != nil {
			return 0, err
		}
		if g.board == "game_charity" {
			for i, board := range netBoards {
				seq := g.seq
				if i > 0 {
					seq = g.netSeq[i-1]
				}
				if err := changeTotal(ctx, tx, g.user, board, "7d", g.netDelta[i], g.at, 0, seq); err != nil {
					return 0, err
				}
			}
			if err := applyBiddingExpiry(ctx, tx, g.user, g.biddingDelta, g.at, g.biddingSeq); err != nil {
				return 0, err
			}
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM game_rank_expiry_work WHERE id=1`)
	} else {
		if g.delta.BitLen() > 256 {
			return 0, ErrInvalid
		}
		mag := new(big.Int).Abs(g.delta).FillBytes(make([]byte, 32))
		netRaw := [3][]byte{}
		for i, value := range g.netDelta {
			if value.BitLen() > 256 {
				return 0, ErrInvalid
			}
			netRaw[i] = new(big.Int).Abs(value).FillBytes(make([]byte, 32))
		}
		if g.biddingDelta.BitLen() > 256 {
			return 0, ErrInvalid
		}
		biddingMagnitude := new(big.Int).Abs(g.biddingDelta).FillBytes(make([]byte, 32))
		_, err = tx.ExecContext(ctx, `INSERT INTO game_rank_expiry_work(id,user_id,board,window,expires_at,delta_sign,delta_mag,last_seq,net_game_delta_sign,net_game_delta_mag,net_fishing_delta_sign,net_fishing_delta_mag,net_blackjack_delta_sign,net_blackjack_delta_mag,net_fishing_last_seq,net_blackjack_last_seq,net_bidding_delta_sign,net_bidding_delta_mag,net_bidding_last_seq) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET delta_sign=excluded.delta_sign,delta_mag=excluded.delta_mag,last_seq=excluded.last_seq,net_game_delta_sign=excluded.net_game_delta_sign,net_game_delta_mag=excluded.net_game_delta_mag,net_fishing_delta_sign=excluded.net_fishing_delta_sign,net_fishing_delta_mag=excluded.net_fishing_delta_mag,net_blackjack_delta_sign=excluded.net_blackjack_delta_sign,net_blackjack_delta_mag=excluded.net_blackjack_delta_mag,net_fishing_last_seq=excluded.net_fishing_last_seq,net_blackjack_last_seq=excluded.net_blackjack_last_seq,net_bidding_delta_sign=excluded.net_bidding_delta_sign,net_bidding_delta_mag=excluded.net_bidding_delta_mag,net_bidding_last_seq=excluded.net_bidding_last_seq`, g.user, g.board, g.window, g.at, g.delta.Sign(), mag, g.seq, g.netDelta[0].Sign(), netRaw[0], g.netDelta[1].Sign(), netRaw[1], g.netDelta[2].Sign(), netRaw[2], g.netSeq[0], g.netSeq[1], g.biddingDelta.Sign(), biddingMagnitude, g.biddingSeq)
	}
	return len(items), err
}
