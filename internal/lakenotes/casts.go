package lakenotes

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	storedcheckpoint "github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

type castRow struct {
	id, period, storedPhase    string
	user, generation, revision int64
	state                      rules.Cast
	elapsed                    int64
	started, lease             sql.NullInt64
}

const castColumns = "id,user_id,coalesce(source_period_id,''),rules_id,storage_version,generation,revision,snapshot,reward_plan,phase,paused,last_tick,held,active_elapsed_ns,active_started_at_ns,lease_until_ns"

func scanCast(scan func(...any) error) (castRow, error) {
	return scanCastContext(context.Background(), scan)
}

func scanCastContext(ctx context.Context, scan func(...any) error) (_ castRow, resultErr error) {
	var row castRow
	var snapshot, reward []byte
	var rulesID string
	var version int
	var paused, held bool
	var tick uint64
	e := scan(&row.id, &row.user, &row.period, &rulesID, &version, &row.generation, &row.revision, &snapshot, &reward, &row.storedPhase, &paused, &tick, &held, &row.elapsed, &row.started, &row.lease)
	if errors.Is(e, sql.ErrNoRows) {
		return row, ErrNotFound
	}
	if e != nil {
		return row, e
	}
	decode := lakePhase(ctx, "decode")
	defer func() { decode(resultErr) }()
	if row.storedPhase == "cancelled" {
		if !paused || held || string(reward) != "{}" {
			return row, ErrInvariant
		}
		row.state, e = decodeCancelledCast(version, rulesID, snapshot)
	} else {
		row.state, e = decodeStoredCast(version, rulesID, snapshot)
	}
	if e != nil {
		return row, ErrInvariant
	}
	// Decode validated the full snapshot. Revalidate only when separately
	// persisted reward or controller fields can change that validated state.
	recheck := string(reward) != "{}" || row.state.Paused != paused || row.state.Held != held
	if string(reward) != "{}" {
		if e = json.Unmarshal(reward, &row.state.Reward); e != nil {
			return row, ErrInvariant
		}
	}
	if row.state.Tick != tick || (row.storedPhase != "cancelled" && row.state.Phase != row.storedPhase) {
		return row, ErrInvariant
	}
	row.state.Paused, row.state.Held = paused, held
	if recheck {
		if e = rules.ValidateCast(row.state); e != nil {
			return row, ErrInvariant
		}
	}
	row.state.Phase = row.storedPhase
	return row, nil
}

// A terminal cast may still exist for a live receipt or pending cleanup.
// Ordinary reads, new operations and export all use the same half-open window.
const visibleCastSQL = "(terminal_at IS NULL OR terminal_at>?)"

func visibleCastTx(ctx context.Context, tx *sql.Tx, user int64, id string, now int64) (castRow, error) {
	return scanCastContext(ctx, tx.QueryRowContext(ctx, "SELECT "+castColumns+" FROM lake_notes_casts WHERE id=? AND user_id=? AND "+visibleCastSQL, id, user, now-terminalRetentionSeconds).Scan)
}

// Only a previously authorized, unexpired replay may read past that window.
func castTx(ctx context.Context, tx *sql.Tx, user int64, id string) (castRow, error) {
	return scanCastContext(ctx, tx.QueryRowContext(ctx, "SELECT "+castColumns+" FROM lake_notes_casts WHERE id=? AND user_id=?", id, user).Scan)
}
func currentCastTx(ctx context.Context, tx *sql.Tx, user int64) (_ castRow, resultErr error) {
	finish := lakePhase(ctx, "current_cast")
	defer func() {
		if errors.Is(resultErr, ErrNotFound) {
			finish(nil)
		} else {
			finish(resultErr)
		}
	}()
	return scanCastContext(ctx, tx.QueryRowContext(ctx, "SELECT "+castColumns+" FROM lake_notes_casts WHERE user_id=? AND phase IN ('waiting','playing')", user).Scan)
}
func (c castRow) view(profileRevision int64) CastView {
	action := ""
	if c.state.Paused && !castEnded(c.state) {
		action = "resume"
	}
	return CastView{ID: c.id, SourcePeriodID: c.period, RulesID: c.state.RulesID, Generation: rev(c.generation), Revision: rev(c.revision), AckTick: c.state.Tick, Phase: c.state.Phase, Paused: c.state.Paused, Readonly: c.state.Paused || castEnded(c.state), RecoveryAction: action, State: c.state, ProfileRevision: rev(profileRevision)}
}
func (c *castRow) accrue(now int64) error {
	if c.state.Paused || !c.started.Valid {
		return nil
	}
	end := min(now, c.lease.Int64)
	if end > c.started.Int64 {
		delta := end - c.started.Int64
		if c.elapsed > math.MaxInt64-delta {
			return ErrCapacity
		}
		c.elapsed += delta
	}
	c.started = sql.NullInt64{Int64: now, Valid: true}
	return nil
}
func (c *castRow) stop(now int64) error {
	if e := c.accrue(now); e != nil {
		return e
	}
	c.state.Paused, c.state.Held = true, false
	c.started, c.lease = sql.NullInt64{}, sql.NullInt64{}
	return nil
}
func saveCastTx(ctx context.Context, tx *sql.Tx, c *castRow, now time.Time, ack any) error {
	if c.revision == math.MaxInt64 {
		return ErrCapacity
	}
	state := c.state
	if state.Phase == "cancelled" {
		// The row records the cancellation; the rules codec saves the last playable checkpoint.
		if (c.storedPhase != "waiting" && c.storedPhase != "playing") || !state.Paused || state.Held || state.Result != nil || state.Reward != nil {
			return ErrInvariant
		}
		state.Phase = c.storedPhase
	}
	state.Reward = nil

	encode := lakePhase(ctx, "encode")
	raw, e := storedcheckpoint.Encode(state)
	encode(e)
	if e != nil {
		return e
	}
	reward := []byte("{}")
	if c.state.Reward != nil {
		reward, e = json.Marshal(c.state.Reward)
		if e != nil {
			return e
		}
	}
	last, e := json.Marshal(ack)
	if e != nil {
		return e
	}
	// Updating phase makes SQLite rewrite the active-cast uniqueness index,
	// even when this checkpoint only advanced ticks within the same phase.
	const update = "UPDATE lake_notes_casts SET rules_id=?,storage_version=?,paused=?,generation=?,revision=revision+1,last_tick=?,snapshot=?,reward_plan=?,held=?,active_elapsed_ns=?,active_started_at_ns=?,lease_until_ns=?,last_ack_json=?,updated_at=?"
	const where = " WHERE id=? AND user_id=? AND revision=?"
	query := update + where
	args := []any{rules.RulesID, castStorageVersion, c.state.Paused, c.generation, c.state.Tick, raw, reward, c.state.Held, c.elapsed, c.started, c.lease, string(last), now.Unix()}
	if c.state.Phase != c.storedPhase || castEnded(c.state) {
		var terminal any
		if castEnded(c.state) {
			terminal = now.Unix()
		}
		query = update + ",phase=?,terminal_at=?" + where
		args = append(args, c.state.Phase, terminal)
	}
	args = append(args, c.id, c.user, c.revision)
	write := lakePhase(ctx, "write")
	r, e := tx.ExecContext(ctx, query, args...)
	write(e)
	if e != nil {
		return e
	}
	n, e := r.RowsAffected()
	if e != nil {
		return e
	}
	if n != 1 {
		return ErrConflict
	}
	c.revision++
	c.storedPhase = c.state.Phase
	return nil
}
func (s *Service) castResultTx(ctx context.Context, tx *sql.Tx, c castRow, now time.Time, known profileProjection) (CastResult, error) {
	// A live cast is the unique current cast for this user. A historical
	// terminal target is not: its profile must still read the current cast.
	if !castEnded(c.state) {
		known.current, known.currentKnown = &c, true
	}
	p, e := s.profileViewFromTx(ctx, tx, c.user, now, known)
	if e != nil {
		return CastResult{}, e
	}
	r, _ := revision(p.Revision, false)
	v := c.view(r)
	if p.Readonly && !castEnded(c.state) {
		v.Readonly = true
		v.RecoveryAction = "closed"
	}
	return CastResult{Cast: v, Profile: p}, nil
}

// The successful checkpoint already authorized and saved these values in this
// transaction. Only wallet balances still need to be projected from the DB.
func checkpointResultTx(ctx context.Context, tx *sql.Tx, c castRow, row profileRow, settings Settings) (_ CastResult, resultErr error) {
	finish := lakePhase(ctx, "projection")
	defer func() { finish(resultErr) }()
	wallet, err := walletTx(ctx, tx, c.user)
	if err != nil {
		return CastResult{}, err
	}
	v := c.view(row.revision)
	p := ProfileView{Revision: rev(row.revision), RulesID: rules.RulesID, Profile: row.profile, Wallet: wallet, Settings: settings}
	if !castEnded(c.state) {
		p.Cast = &v
	}
	return CastResult{Cast: v, Profile: p}, nil
}

// Terminal casts are paused by the schema constraint. Naming the active phases
// lets SQLite use the partial index instead of scanning retained history.
const liveLeaseCountSQL = "SELECT count(*) FROM lake_notes_casts WHERE phase IN ('waiting','playing') AND paused=0 AND lease_until_ns>? AND id<>?"

func (s *Service) capacityTx(ctx context.Context, tx *sql.Tx, now int64, except string) (resultErr error) {
	finish := lakePhase(ctx, "capacity")
	defer func() { finish(resultErr) }()
	var count int
	e := tx.QueryRowContext(ctx, liveLeaseCountSQL, now, except).Scan(&count)
	if e != nil {
		return e
	}
	if count >= MaxLeases {
		return ErrCapacity
	}
	return nil
}

// A second start or a replay only reads the latest progress. Only a fresh
// start or an explicit resume grants control of a running cast to this tab.
func (s *Service) observeCastTx(ctx context.Context, tx *sql.Tx, c castRow, now time.Time, known profileProjection) (CastResult, error) {
	out, err := s.castResultTx(ctx, tx, c, now, known)
	if err != nil {
		return CastResult{}, err
	}
	out.Cast.Readonly = true
	if out.Profile.Cast != nil {
		out.Profile.Cast.Readonly = true
	}
	return out, nil
}

// Start chooses an ID. Pause and resume already bind it into the request digest.
// A full receipt issued earlier decodes into CastResult in exactly the same way.
func (s *Service) controllerReplay(ctx context.Context, user int64, target string) *replayProjection[CastResult] {
	return &replayProjection[CastResult]{
		stored: func(v CastResult) any {
			if target != "" {
				return struct{}{}
			}
			return map[string]map[string]string{"cast": {"id": v.Cast.ID}}
		},
		readTx: func(tx *sql.Tx, now time.Time, saved CastResult) (CastResult, error) {
			id := target
			if id == "" {
				id = saved.Cast.ID
				if !db.ValidateOpaqueID(id, "lnc_") {
					return CastResult{}, ErrInvariant
				}
			}
			// Do not let cleanup slip between accepting the original key and
			// projecting its historical target alongside today's active cast.
			known, err := s.castAdmissionTx(ctx, tx, user, now)
			if err != nil {
				return CastResult{}, err
			}
			if err = s.expireUserTx(ctx, tx, user, now, known.readonly); err != nil {
				return CastResult{}, err
			}
			c, err := castTx(ctx, tx, user, id)
			if err != nil {
				return CastResult{}, err
			}
			return s.observeCastTx(ctx, tx, c, now, known)
		},
	}
}

func (s *Service) Start(ctx context.Context, user int64, key string, in StartInput) (MutationResult[CastResult], error) {
	expected, e := revision(in.ExpectedProfileRevision, false)
	if e != nil {
		return MutationResult[CastResult]{}, e
	}
	return mutateWithProjection(ctx, s, user, false, key, "POST", baseRoute+"/casts", in, s.controllerReplay(ctx, user, ""), func(tx *sql.Tx, now time.Time, event *mutation) (CastResult, error) {
		settings, e := s.qualifiedTx(ctx, tx, user, now.Unix())
		if e != nil {
			return CastResult{}, e
		}
		if e = s.expireUserTx(ctx, tx, user, now, false); e != nil {
			return CastResult{}, e
		}
		c, e := currentCastTx(ctx, tx, user)
		if e == nil {
			event.passive = true
			return s.observeCastTx(ctx, tx, c, now, profileProjection{settings: &settings})
		}
		if !errors.Is(e, ErrNotFound) {
			return CastResult{}, e
		}
		if e = s.capacityTx(ctx, tx, now.UnixNano(), ""); e != nil {
			return CastResult{}, e
		}
		row, e := profileTx(ctx, tx, user, true, now.Unix())
		if e != nil {
			return CastResult{}, e
		}
		if row.revision != expected {
			return CastResult{}, ErrConflict
		}
		seed, e := s.seed()
		if e != nil {
			return CastResult{}, e
		}
		advance := lakePhase(ctx, "rules")
		next, state, e := rules.Start(row.profile, s.random, seed)
		advance(e)
		if e != nil {
			return CastResult{}, e
		}
		row.profile = next
		if e = saveProfileTx(ctx, tx, user, &row, now.Unix()); e != nil {
			return CastResult{}, e
		}
		id, e := db.GenerateOpaqueID("lnc_")
		if e != nil {
			return CastResult{}, e
		}
		deadline := now.Add(LeaseDuration).UnixNano()
		encode := lakePhase(ctx, "encode")
		raw, e := storedcheckpoint.Encode(state)
		encode(e)
		if e != nil {
			return CastResult{}, e
		}
		insert := lakePhase(ctx, "insert")
		_, e = tx.ExecContext(ctx, "INSERT INTO lake_notes_casts(id,user_id,source_period_id,rules_id,storage_version,phase,paused,generation,revision,last_tick,snapshot,reward_plan,held,active_elapsed_ns,active_started_at_ns,lease_until_ns,created_at,updated_at) VALUES(?,?,?,?,?,?,0,1,1,0,?,X'7b7d',0,0,?,?,?,?)", id, user, nil, rules.RulesID, castStorageVersion, state.Phase, raw, now.UnixNano(), deadline, now.Unix(), now.Unix())
		insert(e)
		if e != nil {
			return CastResult{}, e
		}
		// The storage encoder validated the new state. The insert stored these exact
		// controller values; no hook or further mutation invalidates them.
		c = castRow{id: id, user: user, generation: 1, revision: 1, state: state,
			started: sql.NullInt64{Int64: now.UnixNano(), Valid: true}, lease: sql.NullInt64{Int64: deadline, Valid: true}}
		return s.castResultTx(ctx, tx, c, now, profileProjection{row: &row, settings: &settings})
	})
}

func (s *Service) Cast(ctx context.Context, user int64, id string) (CastResult, error) {
	if !db.ValidateOpaqueID(id, "lnc_") {
		return CastResult{}, ErrInvalid
	}
	return s.readCastProfile(ctx, user, id)
}

// A current session and admission are required in whichever snapshot supplies
// the view. Only a lease that must actually be paused needs the writer.
func (s *Service) readCastProfile(ctx context.Context, user int64, id string) (CastResult, error) {
	ctx = context.WithValue(ctx, lakeOperationContextKey{}, "lake_profile")
	now, err := s.clock()
	if err != nil {
		return CastResult{}, err
	}
	out, needsPause, err := s.readCastProfileAt(ctx, user, id, now, true)
	if err == nil && needsPause {
		out, _, err = s.readCastProfileAt(ctx, user, id, now, false)
	}
	return out, err
}

func (s *Service) castAdmissionTx(ctx context.Context, tx *sql.Tx, user int64, now time.Time) (profileProjection, error) {
	settings, err := s.qualifiedTx(ctx, tx, user, now.Unix())
	if err != nil && !closedError(err) {
		return profileProjection{}, err
	}
	return profileProjection{settings: &settings, readonly: err != nil}, nil
}

func (s *Service) readCastProfileAt(ctx context.Context, user int64, id string, now time.Time, readOnly bool) (_ CastResult, needsPause bool, resultErr error) {
	pool := s.database
	if readOnly {
		pool = s.readDatabase
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, pool, &sql.TxOptions{ReadOnly: readOnly}, "lake_profile")
	if err != nil {
		return CastResult{}, false, err
	}
	defer func() { finish(resultErr) }()
	if err = s.authorize(ctx, tx, user, false); err != nil {
		return CastResult{}, false, err
	}
	known, err := s.castAdmissionTx(ctx, tx, user, now)
	if err != nil {
		return CastResult{}, false, err
	}
	closed := known.readonly
	if readOnly {
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM lake_notes_casts
WHERE user_id=? AND phase IN ('waiting','playing') AND paused=0 AND (? OR lease_until_ns<=?))`, user, closed, now.UnixNano()).Scan(&needsPause)
		if err != nil || needsPause {
			return CastResult{}, needsPause, err
		}
	} else if err := s.expireUserTx(ctx, tx, user, now, closed); err != nil {
		return CastResult{}, false, err
	}
	var out CastResult
	if id == "" {
		out.Profile, err = s.profileViewFromTx(ctx, tx, user, now, known)
	} else {
		var cast castRow
		cast, err = visibleCastTx(ctx, tx, user, id, now.Unix())
		if err == nil {
			out, err = s.castResultTx(ctx, tx, cast, now, known)
		}
	}
	if err != nil {
		return out, false, err
	}
	return out, false, tx.Commit()
}

func decodeEdges(c castRow, in CheckpointInput) ([]bool, error) {
	if in.FromTick != c.state.Tick+1 || in.ToTick < in.FromTick || in.ToTick > rules.MaxSafeInteger || in.ToTick-in.FromTick >= MaxCheckpointTicks || len(in.Edges) > 120 || in.InitialHeld != c.state.Held {
		return nil, ErrConflict
	}
	held := in.InitialHeld
	last := uint64(0)
	for _, edge := range in.Edges {
		if edge.Tick < in.FromTick || edge.Tick > in.ToTick || edge.Tick <= last || edge.Held == held {
			return nil, ErrInvalid
		}
		last, held = edge.Tick, edge.Held
	}
	states := make([]bool, in.ToTick-in.FromTick+1)
	held = in.InitialHeld
	edge := 0
	for tick := in.FromTick; tick <= in.ToTick; tick++ {
		if edge < len(in.Edges) && in.Edges[edge].Tick == tick {
			held = in.Edges[edge].Held
			edge++
		}
		states[tick-in.FromTick] = held
	}
	return states, nil
}
func (s *Service) budget(user int64, now time.Time) error {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	second := now.Unix()
	if s.budgetSecond != second {
		s.budgetSecond = second
		s.budgetTotal = 0
		clear(s.budgetUsers)
	}
	if s.budgetTotal >= 256 || s.budgetUsers[user] >= 4 {
		return ErrCapacity
	}
	s.budgetTotal++
	s.budgetUsers[user]++
	return nil
}
func (s *Service) Checkpoint(ctx context.Context, user int64, id, key string, in CheckpointInput) (MutationResult[CastResult], error) {
	ctx = context.WithValue(ctx, lakeOperationContextKey{}, "lake_checkpoint")
	generation, e := revision(in.Generation, false)
	if e != nil {
		return MutationResult[CastResult]{}, e
	}
	expected, e := revision(in.ExpectedRevision, false)
	if e != nil || !db.ValidateOpaqueID(id, "lnc_") {
		return MutationResult[CastResult]{}, ErrInvalid
	}
	now, e := s.clock()
	if e != nil {
		return MutationResult[CastResult]{}, e
	}
	if e = s.budget(user, now); e != nil {
		return MutationResult[CastResult]{}, e
	}
	result, e := mutate(ctx, s, user, false, key, "POST", baseRoute+"/casts/"+id+"/checkpoint", in, func(tx *sql.Tx, now time.Time, event *mutation) (CastResult, error) {
		event.checkpoint = true
		c, e := visibleCastTx(ctx, tx, user, id, now.Unix())
		if e != nil {
			return CastResult{}, e
		}
		if c.generation != generation || c.revision != expected {
			observability.MarkLakeDecision(ctx, observability.LakeControlChanged)
			return CastResult{}, ErrConflict
		}
		if castEnded(c.state) {
			observability.MarkLakeDecision(ctx, observability.LakeEnded)
			return CastResult{}, ErrConflict
		}
		settings, gateErr := s.qualifiedTx(ctx, tx, user, now.Unix())
		if gateErr != nil && !closedError(gateErr) {
			return CastResult{}, gateErr
		}
		expired := !c.state.Paused && c.lease.Valid && now.UnixNano() >= c.lease.Int64
		if gateErr != nil || expired {
			event.passive = true
			if !c.state.Paused {
				if e = c.stop(now.UnixNano()); e != nil {
					return CastResult{}, e
				}
				if e = saveCastTx(ctx, tx, &c, now, map[string]any{}); e != nil {
					return CastResult{}, e
				}
			}
			out, e := s.castResultTx(ctx, tx, c, now, profileProjection{settings: &settings, readonly: gateErr != nil})
			if gateErr != nil {
				out.Cast.RecoveryAction = "closed"
			}
			return out, e
		}
		if c.state.Paused {
			observability.MarkLakeDecision(ctx, observability.LakePaused)
			return CastResult{}, ErrConflict
		}
		states, e := decodeEdges(c, in)
		if e != nil {
			if errors.Is(e, ErrConflict) {
				observability.MarkLakeDecision(ctx, observability.LakeDiscontinuous)
			}
			return CastResult{}, e
		}
		if e = c.accrue(now.UnixNano()); e != nil {
			return CastResult{}, e
		}
		budget := uint64(c.elapsed/int64(time.Second))*60 + uint64(c.elapsed%int64(time.Second))*60/uint64(time.Second) + 120
		if in.ToTick > budget {
			observability.MarkLakeDecision(ctx, observability.LakeAheadOfClock)
			return CastResult{}, ErrConflict
		}
		row, e := profileTx(ctx, tx, user, false, now.Unix())
		if e != nil {
			return CastResult{}, e
		}
		advance := lakePhase(ctx, "rules")
		row.profile, c.state, e = rules.Advance(row.profile, c.state, states)
		advance(e)
		if e != nil {
			return CastResult{}, e
		}
		if c.state.Phase == "success" && c.state.Treasure != nil && c.state.Treasure.Secured && c.state.Reward == nil {
			row.profile, c.state, e = rules.ResolveTreasure(row.profile, c.state, s.random)
			if e != nil {
				return CastResult{}, e
			}
		}
		if castEnded(c.state) {
			if e = c.stop(now.UnixNano()); e != nil {
				return CastResult{}, e
			}
		} else {
			c.started = sql.NullInt64{Int64: now.UnixNano(), Valid: true}
			deadline := now.Add(LeaseDuration).UnixNano()
			c.lease = sql.NullInt64{Int64: deadline, Valid: true}
		}
		if e = saveProfileTx(ctx, tx, user, &row, now.Unix()); e != nil {
			return CastResult{}, e
		}
		// CanonicalJSON and the former Marshal(in) use the same typed JSON.
		// Reuse its bytes, keeping this plain input hash separate from HMAC.
		event.passive = !in.InitialHeld && len(in.Edges) == 0
		digest := sha256.Sum256(event.canonical)
		ack := map[string]any{"from_tick": in.FromTick, "ack_tick": c.state.Tick, "input_digest": hex.EncodeToString(digest[:])}
		if e = saveCastTx(ctx, tx, &c, now, ack); e != nil {
			return CastResult{}, e
		}
		return checkpointResultTx(ctx, tx, c, row, settings)
	})
	if e == nil && result.Replayed {
		current, readErr := s.Cast(ctx, user, id)
		if readErr != nil {
			return result, readErr
		}
		if current.Cast.Generation != in.Generation {
			observability.MarkLakeDecision(ctx, observability.LakeReplayChanged)
			return result, ErrConflict
		}
		if current.Cast.Readonly && !castEnded(result.Value.Cast.State) {
			result.Value.Cast.Readonly = true
			result.Value.Cast.Paused = current.Cast.Paused
			result.Value.Cast.State.Paused = current.Cast.Paused
			result.Value.Cast.State.Held = false
			result.Value.Cast.RecoveryAction = current.Cast.RecoveryAction
			result.Value.Profile.Readonly = current.Profile.Readonly
			// The UI also observes the profile after replay. Both copies must
			// expose the same pause while retaining the receipt's own progress.
			if active := result.Value.Profile.Cast; active != nil && active.ID == id {
				*active = result.Value.Cast
			}
		}
	}
	if e == nil && result.Value.Cast.Readonly && !castEnded(result.Value.Cast.State) {
		if result.Replayed {
			observability.MarkLakeDecision(ctx, observability.LakeReadOnlyReplay)
		} else {
			observability.MarkLakeDecision(ctx, observability.LakeStopped)
		}
	}
	return result, e
}

func (s *Service) control(ctx context.Context, user int64, id, key string, in ControlInput, resume bool) (MutationResult[CastResult], error) {
	gen, e := revision(in.Generation, false)
	if e != nil {
		return MutationResult[CastResult]{}, e
	}
	expected, e := revision(in.ExpectedRevision, false)
	if e != nil || !db.ValidateOpaqueID(id, "lnc_") {
		return MutationResult[CastResult]{}, ErrInvalid
	}
	suffix := "/pause"
	if resume {
		suffix = "/resume"
	}
	return mutateWithProjection(ctx, s, user, false, key, "POST", baseRoute+"/casts/"+id+suffix, in, s.controllerReplay(ctx, user, id), func(tx *sql.Tx, now time.Time, event *mutation) (CastResult, error) {
		c, e := visibleCastTx(ctx, tx, user, id, now.Unix())
		if e != nil {
			return CastResult{}, e
		}
		event.passive = !resume || castEnded(c.state)
		if castEnded(c.state) {
			// Concurrent requests can acquire the writer in a different order
			// from their decision times. Keep the newest receipt protected.
			if _, e = tx.ExecContext(ctx, "UPDATE lake_notes_casts SET updated_at=max(updated_at,?) WHERE id=? AND user_id=?", now.Unix(), id, user); e != nil {
				return CastResult{}, e
			}
			return s.castResultTx(ctx, tx, c, now, profileProjection{})
		}
		if c.revision != expected || c.generation != gen {
			return CastResult{}, ErrConflict
		}
		known := profileProjection{}
		if resume {
			settings, gateErr := s.qualifiedTx(ctx, tx, user, now.Unix())
			if gateErr != nil {
				return CastResult{}, gateErr
			}
			known.settings = &settings
			if c.generation == math.MaxInt64 {
				return CastResult{}, ErrCapacity
			}
			if e = s.capacityTx(ctx, tx, now.UnixNano(), id); e != nil {
				return CastResult{}, e
			}
		}
		if e = c.stop(now.UnixNano()); e != nil {
			return CastResult{}, e
		}
		if resume {
			c.generation++
			c.state.Paused = false
			c.started = sql.NullInt64{Int64: now.UnixNano(), Valid: true}
			deadline := now.Add(LeaseDuration).UnixNano()
			c.lease = sql.NullInt64{Int64: deadline, Valid: true}
		}
		if e = saveCastTx(ctx, tx, &c, now, map[string]any{}); e != nil {
			return CastResult{}, e
		}
		return s.castResultTx(ctx, tx, c, now, known)
	})
}
func (s *Service) Pause(ctx context.Context, user int64, id, key string, in ControlInput) (MutationResult[CastResult], error) {
	return s.control(ctx, user, id, key, in, false)
}
func (s *Service) Resume(ctx context.Context, user int64, id, key string, in ControlInput) (MutationResult[CastResult], error) {
	return s.control(ctx, user, id, key, in, true)
}
