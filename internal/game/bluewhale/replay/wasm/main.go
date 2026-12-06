//go:build wasip1

package main

import (
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"unsafe"
)

var current *replay.Run
var frame []byte

//go:wasmexport start
func start(mode, seed, w, h uint32) {
	name := "voyage"
	switch mode {
	case 1:
		name = "express"
	case 2:
		name = "endless"
	}
	current = replay.NewRun(name, seed, int(w), int(h), true)
}

//go:wasmexport move
func move(x, y int32) uint32 {
	if current.Step(input(x, y)) {
		return 1
	}
	return 0
}

//go:wasmexport dash
func dash(x, y int32) uint32 {
	if current.Dash(input(x, y)) {
		return 1
	}
	return 0
}

//go:wasmexport pick
func pick(index uint32) uint32 {
	if current.Pick(int(index)) {
		return 1
	}
	return 0
}

//go:wasmexport resize
func resize(w, h uint32) { current.Resize(int(w), int(h)) }

//go:wasmexport render
func render() uint32 {
	frame = current.Frame(frame)
	return uint32(uintptr(unsafe.Pointer(unsafe.SliceData(frame))))
}

//go:wasmexport frameSize
func frameSize() uint32             { return uint32(len(frame)) }
func input(x, y int32) replay.Point { return replay.Point{X: float64(x) / 127, Y: float64(y) / 127} }
func main()                         {}
