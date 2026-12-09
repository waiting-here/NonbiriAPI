package openai

// Source and client wire framing differ. Decoded fields have one shared
// history until a frame is rewritten, buffered separately or omitted.
type streamGuards struct {
	source, output *responseGuard
	flatten        bool
	bufferingTools bool
	comparable     bool
	sameBody       bool
}

func newStreamGuards(source, output *responseGuard, flatten bool) *streamGuards {
	g := &streamGuards{source: source, output: output, flatten: flatten}
	if source == nil || output == nil || len(source.wire.detectors) != len(output.wire.detectors) {
		return g
	}
	for i, d := range source.wire.detectors {
		if other := output.wire.detectors[i]; d.length != other.length || d.digest != other.digest {
			return g
		}
	}
	g.comparable = true
	output.channels = source.channels
	return g
}

func (g *streamGuards) checkSource(body []byte, unchanged, flattenPasses bool) bool {
	g.sameBody = g.comparable && unchanged && (!g.flatten || flattenPasses && !g.bufferingTools)
	if g.comparable && !g.sameBody && g.source.channels == g.output.channels {
		g.output.channels = g.source.channels.clone()
	}
	return g.source.ContainsJSON(body, body)
}

// checkFrame receives exactly "data: " + body + "\n\n". When the source has
// already checked the whole body, only a wire match crossing the framing can
// be new. Each detector still sees its own preceding wire and trailing bytes.
func (g *streamGuards) checkFrame(frame, body []byte) bool {
	if !g.sameBody {
		return g.output.ContainsJSON(frame, body)
	}
	out := g.output
	if out.ContainsBytes(frame[:6]) {
		return true
	}
	for i, d := range out.wire.detectors {
		for _, b := range body[:min(len(body), d.length-1)] {
			if d.push(b) {
				out.matched = true
				return true
			}
		}
		if len(body) >= d.length {
			// The last complete window is entirely inside the common body.
			src := g.source.wire.detectors[i]
			copy(d.window, src.window)
			d.position, d.count, d.hash = src.position, src.count, src.hash
		}
	}
	if out.ContainsBytes(frame[6+len(body):]) {
		return true
	}
	return out.channels != g.source.channels && out.containsJSONValues(body)
}
