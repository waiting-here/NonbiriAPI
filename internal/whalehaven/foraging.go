package whalehaven

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	randv2 "math/rand/v2"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/rules"
)

const forageStep = 30 * time.Second
const forageBatchSize = 16

type foodVisit struct {
	guest, host string
}

// RunForaging checks adopted whales even when neither keeper has a browser open.
// Larger populations are visited in door order, one bounded page at a time.
func (s *Service) RunForaging(ctx context.Context) {
	var seed [32]byte
	rand.Read(seed[:])
	random := randv2.New(randv2.NewChaCha8(seed))
	timer := time.NewTimer(forageStep)
	defer timer.Stop()
	receipts := time.NewTimer(forageStep)
	defer receipts.Stop()
	var cursor string
	var started time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-receipts.C:
			// Receipt expiry follows wall time even while the game is closed.
			// Catch up in small batches without scheduling extra foraging trips.
			sweep, cancel := context.WithTimeout(ctx, time.Second)
			full, err := s.retainReceipts(sweep)
			cancel()
			if err != nil && ctx.Err() == nil {
				slog.Error("whale receipt cleanup failed", "err", err)
			}
			if full {
				receipts.Reset(time.Second)
			} else {
				receipts.Reset(forageStep)
			}
			continue
		case <-timer.C:
		}
		if cursor == "" {
			started = time.Now()
		}
		batchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		next, err := s.forageBatch(batchCtx, cursor, random.IntN)
		cancel()
		if err != nil && ctx.Err() == nil {
			slog.Error("whale foraging batch failed", "err", err)
		}
		cursor = next
		delay := time.Second
		if cursor == "" {
			delay = max(delay, time.Until(started.Add(forageStep)))
		}
		timer.Reset(delay)
	}
}

func (s *Service) forageBatch(ctx context.Context, cursor string, draw func(int) int) (string, error) {
	next, pairs, err := s.findFoodVisits(ctx, cursor, draw)
	if err != nil {
		return next, err
	}
	for _, pair := range pairs {
		if err := s.commitFoodVisit(ctx, pair); err != nil {
			return next, err
		}
	}
	return next, nil
}

// Sweep all adopted doors by their unique index. Sample hosts using the
// open-door index and wrap around the pivot to include earlier doors.
func forageDoors(ctx context.Context, tx *sql.Tx, after string, limit int, wrap bool) ([]string, error) {
	query := "SELECT door FROM whale_haven_profiles WHERE door>? ORDER BY door LIMIT ?"
	if wrap {
		query = "SELECT door FROM whale_haven_profiles WHERE is_open=1 AND door>? ORDER BY door LIMIT ?"
	}
	doors := make([]string, 0, limit)
	read := func(query string) error {
		rows, err := tx.QueryContext(ctx, query, after, limit-len(doors))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var door string
			if err := rows.Scan(&door); err != nil {
				return err
			}
			doors = append(doors, door)
		}
		return rows.Err()
	}
	if err := read(query); err != nil {
		return nil, err
	}
	if wrap && len(doors) < limit {
		if err := read("SELECT door FROM whale_haven_profiles WHERE is_open=1 AND door<=? ORDER BY door LIMIT ?"); err != nil {
			return nil, err
		}
	}
	return doors, nil
}

// Each batch shares one bounded sample. A hungry whale cannot host its
// own trip, so do not spend the search budget on the guests themselves.
func forageNeighbors(ctx context.Context, tx *sql.Tx, pivot string, limit int, guests []*resident) ([]string, error) {
	skip := make(map[string]bool, len(guests))
	for _, guest := range guests {
		skip[guest.door] = true
	}
	doors, err := forageDoors(ctx, tx, pivot, limit+len(skip), true)
	if err != nil {
		return nil, err
	}
	neighbors := doors[:0]
	for _, door := range doors {
		if !skip[door] {
			neighbors = append(neighbors, door)
			if len(neighbors) == limit {
				break
			}
		}
	}
	return neighbors, nil
}

func forageEnabled(ctx context.Context, tx *sql.Tx) (bool, error) {
	var enabled bool
	err := tx.QueryRowContext(ctx, `SELECT (SELECT enabled=0 FROM maintenance_state WHERE id=1)
		AND (SELECT value='1' FROM site_config WHERE key='games_enabled')
		AND COALESCE((SELECT json_extract(document,'$.enabled') FROM whale_haven_settings ORDER BY revision DESC LIMIT 1),0)`).Scan(&enabled)
	return enabled, err
}

func (w *world) forager(door string, openOnly bool) (*resident, error) {
	const eligibleForager = visiblePeer + ` AND NOT EXISTS(SELECT 1 FROM discord_frozen_users f WHERE f.user_id=u.id)`
	r, err := w.residentAtDoor(door, openOnly, eligibleForager)
	if errors.Is(err, errUnavailable) {
		return nil, nil
	}
	return r, err
}

func (w *world) wantsFood(r *resident) bool {
	return r != nil && r.state.Whale.HasCompletedNaming && r.state.Whale.Location.Kind == "home" &&
		!r.state.Whale.IsSleeping && r.state.Whale.Satiety <= 24 && r.state.Home.TroughGrams == 0 && !r.state.CanRefill(w.config)
}

func (r *resident) canAutoVisit() bool {
	return r.open && r.state.Whale.AutoVisitEnabled && !r.state.Whale.NeedsKeeperMeal
}

func (w *world) canShareFood(r *resident) bool {
	return r != nil && r.state.Whale.HasCompletedNaming && r.state.Home.TroughGrams >= 50 &&
		!r.state.BankFull(w.config) && w.guestCount(r.id) < 2
}

func (s *Service) findFoodVisits(ctx context.Context, cursor string, draw func(int) int) (string, []foodVisit, error) {
	tx, err := s.store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	if on, err := forageEnabled(ctx, tx); err != nil || !on {
		return "", nil, err
	}
	doors, err := forageDoors(ctx, tx, cursor, forageBatchSize, false)
	if err != nil || len(doors) == 0 {
		return "", nil, err
	}
	var next string
	if len(doors) == forageBatchSize {
		next = doors[len(doors)-1]
	}
	w, err := openWorld(ctx, tx, s.now().UnixMilli())
	if err != nil {
		return next, nil, err
	}
	var guests []*resident
	var pairs []foodVisit
	for _, door := range doors {
		roll := draw(100)
		if roll >= 38 {
			continue
		}
		r, err := w.forager(door, false)
		if err != nil {
			return next, nil, err
		}
		if r == nil || r.state.Whale.Location.Kind == "foraging" {
			continue
		}
		from := r.savedTick
		if from >= w.now {
			continue
		}
		if err := w.settle(r); err != nil {
			return next, nil, err
		}
		elapsed := w.now - max(from, w.lastPauseEnd)
		if w.wantsFood(r) && elapsed > 0 && (elapsed >= 20_000 || roll < 3) {
			if r.canAutoVisit() && draw(100) < int(w.config.Value("forage_visit_percent")) {
				guests = append(guests, r)
			} else {
				pairs = append(pairs, foodVisit{guest: r.door})
			}
		}
	}
	if len(guests) == 0 {
		return next, pairs, nil
	}
	pivot, err := newDoor()
	if err != nil {
		return next, nil, err
	}
	doors, err = forageNeighbors(ctx, tx, pivot, int(w.config.Value("forage_host_limit")), guests)
	if err != nil {
		return next, nil, err
	}
	var hosts []*resident
	for _, door := range doors {
		h, err := w.forager(door, true)
		if err != nil {
			return next, nil, err
		}
		// An enabled refill could have filled the bowl under an earlier serving size.
		if h == nil || (h.state.Home.TroughGrams < 50 && !h.state.Home.Buffs.AutoRefillEnabled) {
			continue
		}
		if err := w.settle(h); err != nil {
			return next, nil, err
		}
		if w.canShareFood(h) {
			hosts = append(hosts, h)
		}
	}
	for _, g := range guests {
		if len(hosts) == 0 {
			pairs = append(pairs, foodVisit{guest: g.door})
			continue
		}
		i := draw(len(hosts))
		h := hosts[i]
		pairs = append(pairs, foodVisit{g.door, h.door})
		// Reserve this slot in the projection for the rest of this batch.
		w.visits[g.id] = &visit{guest: g.id, host: h.id}
		if w.guestCount(h.id) >= 2 {
			hosts[i] = hosts[len(hosts)-1]
			hosts = hosts[:len(hosts)-1]
		}
	}
	return next, pairs, nil
}

func (s *Service) commitFoodVisit(ctx context.Context, pair foodVisit) error {
	tx, err := s.store.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if on, err := forageEnabled(ctx, tx); err != nil || !on {
		return err
	}
	w, err := openWorld(ctx, tx, s.now().UnixMilli())
	if err != nil {
		return err
	}
	g, err := w.forager(pair.guest, false)
	if err != nil || g == nil || g.savedTick > w.now {
		return err
	}
	if err := w.settle(g); err != nil || !w.wantsFood(g) {
		return err
	}
	var host *resident
	if pair.host != "" && g.canAutoVisit() && w.config.Value("forage_visit_percent") > 0 {
		host, err = w.forager(pair.host, true)
		if err != nil {
			return err
		}
		if host != nil {
			if err := w.settle(host); err != nil {
				return err
			}
		}
	}
	if w.canShareFood(host) && host.savedTick <= w.now {
		w.startVisit(g, host, true, "家里断粮，小鲸自己游去邻居家蹭饭了", "一只饿着肚子的小鲸闻着饭香游来了")
	} else {
		g.state.Whale.Location = rules.Location{Kind: "foraging", StartedAt: w.now}
		g.state.Whale.TempEmotion = nil
		g.dirty = true
		w.remember(event{user: g.id, at: w.now, kind: "interact", text: "小鲸饿了，游到海里找食去了"})
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	if err := w.save("auto_visit", op); err != nil {
		return err
	}
	return tx.Commit()
}
