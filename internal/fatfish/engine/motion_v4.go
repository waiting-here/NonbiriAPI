package engine

// Version 4 steers around the actual body of the fish, including at the
// edge of the field. A prediction never authorizes translation. Only
// canMove can do that, and it still checks overlap and the real substep.
func (engine *Engine) blockedAhead(fish *FishState, heading int, lead int64) bool {
	sine, cosine := sinCos(heading)
	x := fish.X + lead*cosine/trigScale
	y := fish.Y + lead*sine/trigScale
	return x < FishRadius || x > FieldWidth-FishRadius ||
		y < FishRadius || y > FieldHeight-FishRadius ||
		engine.intersectsAnySolid(x, y, false)
}

// Try shallow angles first. Wide probes alone miss a clear path through a
// tight passage. Only a symmetric contact needs a random choice of side.
func (engine *Engine) chooseTurnSide(fish *FishState, lead int64) int {
	for _, offset := range [...]int{32, 96, 256, 512, 1024, 1536} {
		left := engine.blockedAhead(fish, fish.Heading-offset, lead)
		right := engine.blockedAhead(fish, fish.Heading+offset, lead)
		if left != right {
			if left {
				return 1
			}
			return -1
		}
	}
	if NextTurnWord(&fish.RNG)&1 != 0 {
		return 1
	}
	return -1
}

func (engine *Engine) moveSubstepV4(fish *FishState, start Point, distance int64) {
	overlap := engine.overlapAt(fish.X, fish.Y)
	if overlap.full {
		// Picking the tool back up releases the fish on its original course.
		clearMotionTurn(fish)
		return
	}
	next, xRema, yRema, canMove := engine.canMove(fish, fish.Heading, distance)
	escaping := false
	if canMove {
		for _, area := range overlap.areas {
			if area.Sign() > 0 {
				escaping = true
				break
			}
		}
	}

	// Look ahead 1/16 s, capped at seven pixels. Keep the chosen direction
	// until the trailing shoulder clears, but release early between two walls.
	lead := min(int64(engine.level.SpeedPixelsPerSecond)*4, 7*64)
	blocked := !canMove || engine.blockedAhead(fish, fish.Heading, lead)
	shoulder := fish.TurnDir * 416
	rounding := !blocked && shoulder != 0 &&
		engine.blockedAhead(fish, fish.Heading-shoulder, lead) &&
		!engine.blockedAhead(fish, fish.Heading+shoulder, lead)
	if escaping || !blocked && !rounding {
		clearMotionTurn(fish)
	} else {
		if fish.TurnDir == 0 {
			fish.TurnDir = engine.chooseTurnSide(fish, lead)
		}
		rate := sideTurnNumeratorV3
		if blocked {
			rate = frontTurnNumeratorV3
		}
		applyMotionTurn(fish, rate, turnDenominatorV3)
	}
	// The turn affects the upcoming substep. Keep moving on the current
	// tangent where possible, even while steering.
	if canMove {
		fish.X, fish.Y, fish.XRema, fish.YRema = next.X, next.Y, xRema, yRema
		engine.resolveContact(fish, start, next)
	}
}
