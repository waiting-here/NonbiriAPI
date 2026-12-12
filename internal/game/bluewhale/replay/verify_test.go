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
	for _, game := range []string{"express-42", "voyage-42", "express-idle-42", "express-a20-283"} {
		t.Run(game, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("testdata", game+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var fixture struct {
				Body                                 json.RawMessage
				Mode                                 string
				Seed                                 uint32
				Won                                  bool
				Score, Ticks, Challenge, ResultScore int
			}
			if err = json.Unmarshal(data, &fixture); err != nil {
				t.Fatal(err)
			}
			count, err := TickCount(fixture.Body)
			if err != nil || count != fixture.Ticks {
				t.Fatalf("ticks %d, err %v", count, err)
			}
			got, err := VerifyRun(t.Context(), fixture.Seed, fixture.Mode, fixture.Challenge, nil, fixture.Body, "finish")
			if fixture.ResultScore > 0 && got.Score != fixture.ResultScore {
				t.Fatalf("score including hull bonus: %d, want %d", got.Score, fixture.ResultScore)
			}
			if err != nil || got.Won != fixture.Won || got.BattleScore != fixture.Score || got.Ticks != fixture.Ticks {
				t.Fatalf("got %+v, err %v; want won=%v battle score=%d ticks=%d", got, err, fixture.Won, fixture.Score, fixture.Ticks)
			}
		})
	}
}
func TestInvalidReplay(t *testing.T) {
	for _, s := range []string{`{"width":0,"height":800,"commands":""}`, `{"width":800,"height":600,"commands":"","score":5000}`, `{"width":800,"height":600,"commands":""}`, `{"width":800,"height":600,"commands":"AgI=","retired":true}`} {
		if _, e := VerifyRun(t.Context(), 1, "express", 0, nil, []byte(s), "finish"); !errors.Is(e, ErrInvalid) {
			t.Fatalf("expected invalid, got %v", e)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := VerifyRun(ctx, 1, "express", 0, nil, nil, "finish"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestVoyageReturnsAfterLastActiveTick(t *testing.T) {
	r := NewRun("voyage", 1, 800, 600, false)
	r.ticks = MaxTicks - 1
	r.SegmentTicks = MaxTicks - 1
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

func TestRestoreOnlyCurrentVoyageSnapshots(t *testing.T) {
	r := NewRun("express", 42, 1280, 720, false)
	body, err := r.MarshalSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := RestoreSnapshot(body); err != nil {
		t.Fatal("current snapshot", err)
	}
	var saved map[string]json.RawMessage
	if err := json.Unmarshal(body, &saved); err != nil {
		t.Fatal(err)
	}
	for _, version := range []int{1, 2, SnapshotVersion} {
		if version == SnapshotVersion {
			delete(saved, "voyage")
		}
		saved["version"], _ = json.Marshal(version)
		raw, err := json.Marshal(saved)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := RestoreSnapshot(raw); !errors.Is(err, ErrInvalid) {
			t.Fatal("prior version or missing voyage accepted", version, err)
		}
	}
}

func TestSnapshotOmitsRetiredSchedule(t *testing.T) {
	r := NewVoyage("voyage", 42, 800, 600, 0, false)
	body, err := r.MarshalSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil {
		t.Fatal(err)
	}
	if fields["orders"] != nil || fields["next_order"] != nil {
		t.Fatal("current snapshot includes retired schedule")
	}
	for _, tc := range []struct{ orders, cursor string }{
		{`[{"kind":"boss","at":1,"watch":1}]`, "0"},
		{"[{}]", "0"},
		{"[]", "1"},
	} {
		fields["orders"], fields["next_order"] = json.RawMessage(tc.orders), json.RawMessage(tc.cursor)
		raw, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := RestoreSnapshot(raw); !errors.Is(err, ErrInvalid) {
			t.Fatalf("accepted retired schedule %s at %s", tc.orders, tc.cursor)
		}
	}
}

func TestRetiringKeepsVerifiedScore(t *testing.T) {
	got, err := VerifyRun(t.Context(), 1, "express", 0, nil, []byte(`{"width":800,"height":600,"commands":"ADwAAAA=","retired":true}`), "finish")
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

func TestVoyageSegmentedSnapshotMatchesContinuousPlay(t *testing.T) {
	ctx := t.Context()
	// The independent standalone voyage reaches its first two choices on
	// ticks 522 and 1943. Submit the identical controls in three segments.
	seed := uint32(42)
	seg1 := circle(0, 522)
	seg2 := append([]byte{pick, 0}, circle(522, 1943)...)
	seg3 := append([]byte{pick, 0}, circle(1943, 2143)...)
	allCmds := append(append(append([]byte{}, seg1...), seg2...), seg3...)
	retired := true
	fullBody, err := json.Marshal(recording{Width: 1280, Height: 720, Commands: allCmds, Retired: retired})
	if err != nil {
		t.Fatal(err)
	}
	wantRes, err := VerifyRun(ctx, seed, "voyage", 0, nil, fullBody, "finish")
	if err != nil {
		t.Fatalf("full verify failed: %v", err)
	}

	body1, _ := json.Marshal(recording{Width: 1280, Height: 720, Commands: seg1})
	seal1, err := VerifySeal(ctx, seed, "voyage", nil, body1)
	if err != nil || len(seal1.Snapshot) == 0 {
		t.Fatalf("seal1 failed: %v", err)
	}

	if _, err := VerifyRun(ctx, seed, "endless", 0, nil, body1, "seal"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid fresh start in endless, got %v", err)
	}
	badFollow, _ := json.Marshal(recording{Width: 1280, Height: 720, Commands: []byte{move, 1, 0, 0, 0}})
	if _, err := VerifyRun(ctx, seed, "voyage", 0, seal1.Snapshot, badFollow, "finish"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid when resumed segment omits initial pick, got %v", err)
	}

	body2, _ := json.Marshal(recording{Width: 1280, Height: 720, Commands: seg2})
	seal2, err := VerifyRun(ctx, seed, "voyage", 0, seal1.Snapshot, body2, "seal")
	if err != nil || seal2.Ticks <= seal1.Ticks {
		t.Fatalf("seal2 failed: %+v, %v", seal2, err)
	}

	body3, _ := json.Marshal(recording{Width: 1280, Height: 720, Commands: seg3, Retired: retired})
	gotRes, err := VerifySegment(ctx, seed, "voyage", seal2.Snapshot, body3)
	if err != nil {
		t.Fatalf("final segment verify failed: %v", err)
	}
	if gotRes.SegmentTicks != gotRes.Ticks-seal2.Ticks {
		t.Fatal("final segment duration", gotRes.SegmentTicks)
	}
	wantRes.SegmentTicks = gotRes.SegmentTicks
	if !reflect.DeepEqual(gotRes, wantRes) {
		t.Fatalf("segmented mismatch: got %+v, want %+v", gotRes, wantRes)
	}

	overHour := NewVoyage("voyage", 77, 800, 600, 0, false)
	overHour.Mode = "endless"
	overHour.route = routes["endless"]
	overHour.ticks = MaxTicks - 1
	overHour.Time = float64(overHour.ticks) * tickDuration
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
