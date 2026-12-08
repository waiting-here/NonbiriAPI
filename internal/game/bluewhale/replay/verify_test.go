package replay

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestRecordedGames(t *testing.T) {
	for _, game := range []string{"express-42", "voyage-42", "express-idle-42"} {
		t.Run(game, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("testdata", game+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var fixture struct {
				Body         json.RawMessage
				Mode         string
				Seed         uint32
				Won          bool
				Score, Ticks int
			}
			if err = json.Unmarshal(data, &fixture); err != nil {
				t.Fatal(err)
			}
			count, err := TickCount(fixture.Body)
			if err != nil || count != fixture.Ticks {
				t.Fatalf("ticks %d, err %v", count, err)
			}
			got, err := Verify(t.Context(), fixture.Seed, fixture.Mode, fixture.Body)
			want := Result{Won: fixture.Won, Score: fixture.Score, Ticks: fixture.Ticks}
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v, err %v; want %+v", got, err, want)
			}
		})
	}
}
func TestInvalidReplay(t *testing.T) {
	for _, s := range []string{`{"width":0,"height":800,"commands":""}`, `{"width":800,"height":600,"commands":"","score":5000}`, `{"width":800,"height":600,"commands":""}`, `{"width":800,"height":600,"commands":"AgI=","retired":true}`} {
		if _, e := Verify(t.Context(), 1, "express", []byte(s)); !errors.Is(e, ErrInvalid) {
			t.Fatalf("expected invalid, got %v", e)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Verify(ctx, 1, "express", nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestVoyageReturnsAfterLastActiveTick(t *testing.T) {
	r := NewRun("voyage", 1, 800, 600, false)
	r.ticks = MaxTicks - 1
	r.Score = 327
	r.Phase = "pick"
	r.Choices = []string{"haul"}
	if r.Step(Point{}) || r.ticks != MaxTicks-1 || !r.Pick(0) {
		t.Fatal("card selection consumed sailing time")
	}
	if !r.Step(Point{}) || r.Phase != "returned" || r.Score != 1007 || r.Step(Point{}) {
		t.Fatalf("return phase %q, score %d, ticks %d", r.Phase, r.Score, r.ticks)
	}
}

func TestRetiringKeepsVerifiedScore(t *testing.T) {
	got, err := Verify(t.Context(), 1, "express", []byte(`{"width":800,"height":600,"commands":"ADwAAAA=","retired":true}`))
	if err != nil || !got.Returned || got.Won || got.Ticks != 60 {
		t.Fatalf("result %+v, %v", got, err)
	}
}

func TestFullHourOfDenseControlsFitsTransport(t *testing.T) {
	// Use a distinct movement span on every tick, the fastest window updates and
	// more dashes than the 0.22 s dash animation can complete. A choice every
	// four ticks exceeds even 120 foes paying maximum XP on every single tick.
	var actions []byte
	for i := range MaxTicks {
		if i%6 == 0 {
			actions = append(actions, resize, 0, 5, 208, 2)
		}
		if i%13 == 0 {
			actions = append(actions, dash, 127, 0)
		}
		if i%4 == 0 {
			actions = append(actions, pick, 0)
		}
		actions = append(actions, move, 1, 0, byte(i%127), 0)
	}
	body, err := json.Marshal(recording{Width: 1280, Height: 720, Commands: actions})
	if err != nil || len(body) > MaxBodyBytes {
		t.Fatalf("full input is %d bytes, limit %d: %v", len(body), MaxBodyBytes, err)
	}
	if ticks, err := TickCount(body); err != nil || ticks != MaxTicks {
		t.Fatalf("ticks %d: %v", ticks, err)
	}
}

func TestEndlessCrossesOneHourAndMatchesSegmentedSnapshotReplay(t *testing.T) {
	ctx := t.Context()
	seed := uint32(20261206)

	full := NewRun("endless", seed, 960, 540, false)
	var seg1, seg2, seg3 []byte
	current := &seg1
	checkpoints := 0

	stepMove := func(dst *[]byte, dx, dy int8) {
		*dst = append(*dst, move, 1, 0, byte(dx), byte(dy))
	}

	for tick := 0; tick < 12000 && checkpoints < 2; tick++ {
		if full.Phase == "lost" {
			t.Fatalf("unexpected loss at tick %d before two checkpoints", tick)
		}
		if full.Phase == "pick" {
			checkpoints++
			if checkpoints == 1 {
				current = &seg2
			} else {
				current = &seg3
			}
			choice := tick % len(full.Choices)
			if !full.Pick(choice) {
				t.Fatal("pick failed")
			}
			*current = append(*current, pick, byte(choice))
		}
		dx := int8(90)
		dy := int8(40)
		if (tick/90)%2 == 1 {
			dx = -90
		}
		if (tick/60)%2 == 1 {
			dy = -40
		}
		if !full.Step(axes(byte(dx), byte(dy))) {
			t.Fatalf("step rejected at tick %d (phase=%s)", tick, full.Phase)
		}
		stepMove(current, dx, dy)
	}
	if checkpoints < 2 {
		t.Fatalf("expected 2 pick checkpoints, got %d (ticks=%d, level=%d, xp=%.1f)", checkpoints, full.ticks, full.Level, full.XP)
	}
	for range 120 {
		if full.Phase == "pick" {
			if !full.Pick(0) {
				t.Fatal("tail pick failed")
			}
			seg3 = append(seg3, pick, 0)
		}
		if full.Phase != "play" {
			break
		}
		if !full.Step(axes(40, 0)) {
			t.Fatal("tail step failed")
		}
		stepMove(&seg3, 40, 0)
	}

	var allCmds []byte
	allCmds = append(allCmds, seg1...)
	allCmds = append(allCmds, seg2...)
	allCmds = append(allCmds, seg3...)

	retired := full.Phase == "play" || full.Phase == "pick"
	fullBody, err := json.Marshal(recording{Width: 960, Height: 540, Commands: allCmds, Retired: retired})
	if err != nil {
		t.Fatal(err)
	}
	wantRes, err := Verify(ctx, seed, "endless", fullBody)
	if err != nil {
		t.Fatalf("full verify failed: %v", err)
	}

	body1, _ := json.Marshal(recording{Width: 960, Height: 540, Commands: seg1})
	seal1, err := VerifySeal(ctx, seed, "endless", nil, body1)
	if err != nil || len(seal1.Snapshot) == 0 {
		t.Fatalf("seal1 failed: %v", err)
	}

	if _, err := VerifySeal(ctx, seed, "express", nil, body1); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid seal on non-endless, got %v", err)
	}
	badFollow, _ := json.Marshal(recording{Width: 960, Height: 540, Commands: []byte{move, 1, 0, 0, 0}})
	if _, err := VerifySegment(ctx, seed, "endless", seal1.Snapshot, badFollow); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid when resumed segment omits initial pick, got %v", err)
	}

	body2, _ := json.Marshal(recording{Width: 960, Height: 540, Commands: seg2})
	seal2, err := VerifySeal(ctx, seed, "endless", seal1.Snapshot, body2)
	if err != nil || seal2.Ticks <= seal1.Ticks {
		t.Fatalf("seal2 failed: %+v, %v", seal2, err)
	}

	body3, _ := json.Marshal(recording{Width: 960, Height: 540, Commands: seg3, Retired: retired})
	gotRes, err := VerifySegment(ctx, seed, "endless", seal2.Snapshot, body3)
	if err != nil {
		t.Fatalf("final segment verify failed: %v", err)
	}
	if !reflect.DeepEqual(gotRes, wantRes) {
		t.Fatalf("segmented mismatch: got %+v, want %+v", gotRes, wantRes)
	}

	overHour := NewRun("endless", 77, 800, 600, false)
	overHour.ticks = MaxTicks - 1
	overHour.Time = float64(overHour.ticks) * dt
	overHour.HP = overHour.MaxHp
	for range 10 {
		if overHour.Phase == "pick" {
			_ = overHour.Pick(0)
		}
		if !overHour.Step(Point{}) {
			t.Fatal("endless step stopped at 1h boundary")
		}
	}
	if overHour.Phase == "returned" || overHour.Phase == "won" || overHour.ticks <= MaxTicks {
		t.Fatalf("endless forced terminal at 1h: phase=%s ticks=%d", overHour.Phase, overHour.ticks)
	}
}
