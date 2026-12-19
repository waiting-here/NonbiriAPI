package engine

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

const v4GoldenPath = "../../../web/src/shared/fatfish/engine/motion_v4_golden.json"

func returnLane(speed, width int) Level {
	level := motionLevel()
	level.EngineVersion, level.SpeedPixelsPerSecond = 4, speed
	level.Fish[0].X, level.Fish[0].Y = 230*64, 280*64
	top := rectPixels(150, 0, 90, 5)
	bottom := rectPixels(150, 0, 90, 5)
	for i := range top.Outer {
		top.Outer[i].Y += 275*64 - int64(width)*32
		bottom.Outer[i].Y += 280*64 + int64(width)*32
	}
	level.Solids = []Shape{{ID: 2, Polygon: rectPixels(240, 240, 10, 80)}, {ID: 3, Polygon: top}, {ID: 4, Polygon: bottom}}
	level.Bowls[0].Polygon = rectPixels(120, 245, 15, 70)
	return level
}

func TestV4ReturnFromDeadEnd(t *testing.T) {
	for _, speed := range []int{16, 40, 72, 80, 124, 160} {
		for _, width := range []int{17, 18, 19, 20, 21, 22, 24, 28, 32, 40} {
			level := returnLane(speed, width)
			for i := range 8 {
				level.Fish[0].Heading = i * 16
				result, err := Replay(level, [32]byte{byte(i)}, nil, ReplayOptions{})
				if err != nil || !result.Passed || result.TerminalTick > 120*TicksPerSecond/speed+2*TicksPerSecond {
					t.Fatalf("speed %d, width %d, heading %d, result %+v, error %v", speed, width, level.Fish[0].Heading, result, err)
				}
			}
		}
	}
}

func TestV4ClearTheBoundaryWithoutReversingTheTurn(t *testing.T) {
	for _, fish := range []FishSpec{
		{ID: 1, X: 467 * 64, Y: 280 * 64},
		{ID: 1, X: 469 * 64, Y: 280 * 64, Heading: 512},
		{ID: 1, X: 471 * 64, Y: 551 * 64, Heading: 512},
		{ID: 1, X: 9 * 64, Y: 9 * 64, Heading: 2560},
	} {
		for i := range 12 {
			level := motionLevel()
			level.EngineVersion, level.SpeedPixelsPerSecond = 4, 80
			level.Fish[0] = fish
			engine, err := NewEngine(level, [32]byte{byte(i)})
			if err != nil {
				t.Fatal(err)
			}
			sign := 0
			clear := false
			for range 4 * TicksPerSecond {
				if err := engine.Step(nil); err != nil {
					t.Fatal(err)
				}
				current := engine.state.Fish[0]
				if current.TurnDir != 0 {
					if sign != 0 && sign != current.TurnDir {
						t.Fatal("reversed before leaving the wall", fish, current)
					}
					sign = current.TurnDir
				}
				rim := min(current.X, current.Y, FieldWidth-current.X, FieldHeight-current.Y)
				if rim < FishRadius {
					t.Fatal("crossed the boundary")
				}
				if rim >= 64*64 {
					clear = true
					break
				}
			}
			if !clear {
				t.Fatal("never cleared the rim", fish, engine.state.Fish[0])
			}
		}
	}
}

func TestV4ToolLiftAndEscape(t *testing.T) {
	level := motionLevel()
	level.EngineVersion, level.SpeedPixelsPerSecond = 4, 72
	level.Tools = []Tool{{ID: 2, ResourceKey: "barrier", Polygon: rectPixels(-12, -12, 24, 24)}}
	engine := motionEngine(t, level)
	initial := engine.state.Fish[0]
	for tick := range 120 {
		var inputs []InputTuple
		if tick == 0 {
			inputs = []InputTuple{{Tick: tick, Seq: 1, Op: "place", ToolID: 2, X: 100 * 64, Y: 100 * 64}}
		}
		if err := engine.Step(inputs); err != nil {
			t.Fatal(err)
		}
	}
	if held := engine.state.Fish[0]; held.Heading != initial.Heading || held.X != initial.X || held.Y != initial.Y || held.RNG != initial.RNG {
		t.Fatal("a covered fish drifted or changed its course")
	}
	if err := engine.Step([]InputTuple{{Tick: 120, Seq: 2, Op: "place", ToolID: 2, X: 84 * 64, Y: 100 * 64}}); err != nil {
		t.Fatal(err)
	}
	if escaped := engine.state.Fish[0]; escaped.X <= initial.X || escaped.Heading != initial.Heading || escaped.RNG != initial.RNG {
		t.Fatal("a legal escape should be immediate")
	}
	if err := engine.Step([]InputTuple{{Tick: 121, Seq: 3, Op: "place", ToolID: 2, X: 125 * 64, Y: 100 * 64}}); err != nil {
		t.Fatal(err)
	}
	turn := engine.state.Fish[0]
	if turn.TurnDir == 0 || turn.X <= initial.X+64 {
		t.Fatal("fish should steer without stopping")
	}
	if err := engine.Step([]InputTuple{{Tick: 122, Seq: 4, Op: "return", ToolID: 2}}); err != nil {
		t.Fatal(err)
	}
	after := engine.state.Fish[0]
	if after.TurnDir != 0 || after.Heading != turn.Heading || after.RNG != turn.RNG || after.X <= turn.X {
		t.Fatal("the next tick must release the turn after a tool is lifted")
	}
}

func TestV4GoldenVectors(t *testing.T) {
	if os.Getenv("FATFISH_WRITE_V4_GOLDEN") == "1" {
		vectors := []motionVector{}
		for _, old := range generatedV2GoldenCases() {
			if old.Name == "all-count-and-vertex-ceilings-v2" {
				continue
			}
			old.Level.EngineVersion = 4
			vectors = append(vectors, motionVector{Name: strings.TrimSuffix(old.Name, "-v2"), Level: old.Level, Seed: old.Seed, Inputs: old.Inputs})
		}
		corner := motionLevel()
		corner.EngineVersion, corner.DurationSeconds, corner.SpeedPixelsPerSecond = 4, 45, 80
		corner.Fish[0] = FishSpec{ID: 1, X: 471 * 64, Y: 551 * 64, Heading: 512}
		vectors = append(vectors,
			motionVector{Name: "corner-and-open-field", Level: corner, Seed: vectors[0].Seed},
			motionVector{Name: "narrow-return", Level: returnLane(80, 17), Seed: vectors[0].Seed})
		for i := range vectors {
			replayMotionVector(t, &vectors[i])
		}
		encoded, err := json.MarshalIndent(vectors, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(v4GoldenPath, append(encoded, 10), 0644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(v4GoldenPath)
	if err != nil {
		t.Fatal(err)
	}
	var vectors []motionVector
	if err = json.Unmarshal(raw, &vectors); err != nil || len(vectors) != 19 {
		t.Fatal("incomplete vectors", err)
	}
	for _, vector := range vectors {
		t.Run(vector.Name, func(t *testing.T) {
			if vector.Level.EngineVersion != 4 {
				t.Fatal("wrong rules")
			}
			actual := vector
			replayMotionVector(t, &actual)
			if !reflect.DeepEqual(actual, vector) {
				t.Fatal("replay diverged from version 4 trace")
			}
		})
	}
}

func TestV4MaxLoadReplay(t *testing.T) {
	level := maxLoadLevel()
	level.EngineVersion = 4
	testMaxLoadReplay(t, level)
	testMaxLoadPartialGeometryReplay(t, level)
}
