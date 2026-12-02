package replay

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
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
			if err != nil || got != want {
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
