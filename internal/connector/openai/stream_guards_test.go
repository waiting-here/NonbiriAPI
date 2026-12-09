package openai

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"
)

func TestSemanticWindowsMatchIndependentStringChannels(t *testing.T) {
	rng := rand.New(rand.NewPCG(42, 17))
	for range 120 {
		values := map[string]string{}
		materials := [][]byte{[]byte("ab"), []byte("cccga"), []byte("fbdagdfbafe")}
		g := newResponseGuard(materials...)
		for range 100 {
			path := fmt.Sprint(rng.IntN(8))
			var fragment strings.Builder
			for n := rng.IntN(15); n > 0; n-- {
				fragment.WriteByte(byte('a' + rng.IntN(7)))
			}
			values[path] += fragment.String()
			want := false
			for _, m := range materials {
				want = want || strings.Contains(values[path], string(m))
			}
			if matched := g.containsSemanticString(path, fragment.String()); matched != want {
				t.Fatalf("path %q text %q matched=%v", path, values[path], matched)
			}
			if want {
				break
			}
		}
		g.Clear()
	}
}

func TestStreamChecksEveryExtensionChannel(t *testing.T) {
	first := make(map[string]string)
	second := make(map[string]string)
	for i := range 160 {
		key := fmt.Sprintf("extension_%03d", i)
		first[key] = fmt.Sprintf("value%d-", i)
		second[key] = "continued"
	}
	for _, flatten := range []bool{false, true} {
		for _, matches := range []bool{false, true} {
			second["extension_159"] = "complete"
			if matches {
				second["extension_159"] = "X"
			}
			chunks := []string{}
			for _, m := range []map[string]string{first, second} {
				ext, err := json.Marshal(m)
				if err != nil {
					t.Fatal(err)
				}
				body := responseIdentityChunk("id", `{"content":"ok"}`, "null")
				chunks = append(chunks, "data: "+body[:len(body)-1]+`,"extensions":`+string(ext)+"}\n\n")
			}
			chunks = append(chunks, "data: "+responseIdentityChunk("id", "{}", `"stop"`)+"\n\n", "data: [DONE]\n\n")
			result, body := responseIdentityAttempt(t, chunks, flatten, nil, "value159-X")
			if result.Success == matches || strings.Contains(body, "data: [DONE]") == matches {
				t.Fatalf("flatten=%v matches=%v result=%+v", flatten, matches, result)
			}
		}
	}
}

func TestSemanticChannelsRetainOnlyPossibleContinuations(t *testing.T) {
	g := newResponseGuard([]byte("X"), []byte("MARKER"))
	defer g.Clear()
	for i := range 256 {
		path := fmt.Sprint(i)
		if g.containsSemanticString(path, "MAR") || g.containsSemanticString(path, "zzzzzzzz") {
			t.Fatal("incomplete marker")
		}
	}
	if len(g.channels.paths) != 0 {
		t.Fatal("unrelated metadata retained a rolling history")
	}
	if !g.containsSemanticString("one", "abX") {
		t.Fatal("single-byte marker missed")
	}
}

func TestStreamGuardRetainsSeparateSourceAndOutputAfterProjection(t *testing.T) {
	for _, scenario := range []struct {
		name, source, output, last string
		matchSource, matchOutput   bool
	}{
		{"source across rewrite", "B", "C", "Z", true, false},
		{"output across rewrite", "C", "B", "Z", false, true},
		{"neither", "C", "D", "Z", false, false},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			src, out := newResponseGuard([]byte("ABZ")), newResponseGuard([]byte("ABZ"))
			defer src.Clear()
			defer out.Clear()
			g := newStreamGuards(src, out, false)
			data := func(s string) []byte { return []byte(`{"text":"` + s + `"}`) }
			frame := func(s string) bool {
				body := data(s)
				return g.checkFrame([]byte("data: "+string(body)+"\n\n"), body)
			}
			if g.checkSource(data("A"), true, true) || frame("A") ||
				g.checkSource(data(scenario.source), false, true) || frame(scenario.output) {
				t.Fatal("incomplete marker rejected")
			}
			if hit := g.checkSource(data(scenario.last), true, true); hit != scenario.matchSource {
				t.Fatal("source history", hit)
			}
			if !scenario.matchSource && frame(scenario.last) != scenario.matchOutput {
				t.Fatal("output history")
			}
		})
	}
}

func TestSharedBodyStillChecksClientWireFraming(t *testing.T) {
	for _, marker := range []string{`data: {"`, "\"}\n\n", "}\n\ndata: {", "data: {\"k\":\"short\"}\n\ndata: {"} {
		src, out := newResponseGuard([]byte(marker)), newResponseGuard([]byte(marker))
		g := newStreamGuards(src, out, false)
		matched := false
		for _, s := range []string{"short", strings.Repeat("z", 150)} {
			body := []byte(`{"k":"` + s + `"}`)
			if g.checkSource(body, true, true) {
				t.Fatalf("unexpected source match for %q", marker)
			}
			if g.checkFrame([]byte("data: "+string(body)+"\n\n"), body) {
				matched = true
				break
			}
		}
		src.Clear()
		out.Clear()
		if !matched {
			t.Errorf("wire marker missed for %q", marker)
		}
	}
}
