package replay

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"time"
)

const MaxBodyBytes = 2 << 20
const MaxTicks = 60 * 60 * 60

var (
	ErrInvalid = errors.New("invalid blue whale replay")
	ErrBusy    = errors.New("blue whale verification busy")
)

type Result struct {
	Won, Returned bool
	Score, Ticks  int
}
type SealResult struct {
	Snapshot     []byte
	Score, Ticks int
	SegmentTicks int
}
type recording struct {
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Commands []byte `json:"commands"`
	Retired  bool   `json:"retired"`
}

func validView(w, h int) bool { return w >= 1 && w <= 8192 && h >= 1 && h <= 8192 }
func decode(body []byte) (recording, error) {
	var rec recording
	if len(body) == 0 || len(body) > MaxBodyBytes {
		return rec, ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if err := d.Decode(&rec); err != nil || !validView(rec.Width, rec.Height) || rec.Commands == nil {
		return rec, ErrInvalid
	}
	if d.Decode(&struct{}{}) != io.EOF {
		return rec, ErrInvalid
	}
	return rec, nil
}

// Actions preserve their order between steps. Movement spans store a little-endian
// 16-bit tick count and signed joystick axes. A resize stores two 16-bit dimensions.
const (
	move byte = iota
	dash
	pick
	resize
)

func axes(a, b byte) Point { return Point{float64(int8(a)) / 127, float64(int8(b)) / 127} }
func walk(ctx context.Context, commands []byte, r *Run) (int, error) {
	ticks, events := 0, 0
	lastResizeTick := -6
	for len(commands) > 0 {
		events++
		if events&255 == 1 && ctx.Err() != nil {
			return 0, ctx.Err()
		}
		op := commands[0]
		commands = commands[1:]
		size := 0
		switch op {
		case move, resize:
			size = 4
		case dash:
			size = 2
		case pick:
			size = 1
		default:
			return 0, ErrInvalid
		}
		if len(commands) < size {
			return 0, ErrInvalid
		}
		v := commands[:size]
		commands = commands[size:]
		switch op {
		case move:
			n := int(binary.LittleEndian.Uint16(v))
			if n == 0 || v[2] == 128 || v[3] == 128 || ticks+n > MaxTicks {
				return 0, ErrInvalid
			}
			ticks += n
			if r != nil {
				p := axes(v[2], v[3])
				for i := range n {
					if i&63 == 0 && ctx.Err() != nil {
						return 0, ctx.Err()
					}
					if !r.Step(p) {
						return 0, ErrInvalid
					}
				}
			}
		case dash:
			if v[0] == 128 || v[1] == 128 || r != nil && !r.Dash(axes(v[0], v[1])) {
				return 0, ErrInvalid
			}
		case pick:
			if v[0] > 2 || r != nil && !r.Pick(int(v[0])) {
				return 0, ErrInvalid
			}
		case resize:
			w, h := int(binary.LittleEndian.Uint16(v)), int(binary.LittleEndian.Uint16(v[2:]))
			if !validView(w, h) || ticks-lastResizeTick < 6 {
				return 0, ErrInvalid
			}
			if r != nil {
				r.Resize(w, h)
			}
			lastResizeTick = ticks
		}
	}
	if events > 1024+ticks*4 {
		return 0, ErrInvalid
	}
	return ticks, nil
}
func TickCount(body []byte) (int, error) {
	rec, err := decode(body)
	if err != nil {
		return 0, err
	}
	return walk(context.Background(), rec.Commands, nil)
}
func startsWithPick(commands []byte) bool {
	if len(commands) == 0 {
		return false
	}
	if commands[0] == pick {
		return len(commands) >= 2
	}
	return len(commands) >= 7 && commands[0] == resize && commands[5] == pick
}

func prepareRun(seed uint32, mode string, priorSnapshot []byte, rec recording) (*Run, error) {
	if len(priorSnapshot) == 0 {
		return NewRun(mode, seed, rec.Width, rec.Height, false), nil
	}
	r, err := RestoreSnapshot(priorSnapshot)
	if err != nil || r.Mode != mode || r.Phase != "pick" {
		return nil, ErrInvalid
	}
	if len(rec.Commands) > 0 && !startsWithPick(rec.Commands) {
		return nil, ErrInvalid
	}
	r.Resize(rec.Width, rec.Height)
	return r, nil
}

func Verify(ctx context.Context, seed uint32, mode string, body []byte) (Result, error) {
	return VerifySegment(ctx, seed, mode, nil, body)
}

func VerifySegment(ctx context.Context, seed uint32, mode string, priorSnapshot, body []byte) (Result, error) {
	if _, ok := routes[mode]; !ok {
		return Result{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	rec, err := decode(body)
	if err != nil {
		return Result{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	r, err := prepareRun(seed, mode, priorSnapshot, rec)
	if err != nil {
		return Result{}, err
	}
	if _, err = walk(ctx, rec.Commands, r); err != nil {
		return Result{}, err
	}
	if rec.Retired {
		if r.Phase != "play" && r.Phase != "pick" {
			return Result{}, ErrInvalid
		}
	} else if r.Phase != "won" && r.Phase != "lost" && r.Phase != "returned" {
		return Result{}, ErrInvalid
	}
	return Result{Won: r.Phase == "won", Returned: rec.Retired || r.Phase == "returned", Score: r.Score, Ticks: r.ticks}, nil
}

func VerifySeal(ctx context.Context, seed uint32, mode string, priorSnapshot, body []byte) (SealResult, error) {
	if mode != "endless" {
		return SealResult{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return SealResult{}, err
	}
	rec, err := decode(body)
	if err != nil || rec.Retired || len(rec.Commands) == 0 {
		return SealResult{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	r, err := prepareRun(seed, mode, priorSnapshot, rec)
	if err != nil {
		return SealResult{}, err
	}
	segmentTicks, err := walk(ctx, rec.Commands, r)
	if err != nil || r.Phase != "pick" {
		return SealResult{}, ErrInvalid
	}
	snap, err := r.MarshalSnapshot()
	if err != nil {
		return SealResult{}, err
	}
	return SealResult{Snapshot: snap, Score: r.Score, Ticks: r.ticks, SegmentTicks: segmentTicks}, nil
}
