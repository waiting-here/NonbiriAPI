package requestadaptation

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestProtectedInputsStayOnMarkedStrings(t *testing.T) {
	const proposal = `{"expected_revision":"1","fixed_headers":{"mode":"replace","values":{"X-Token":{"action":"replace","value":"","sensitive_paths":[""]},"X-Existing":{"action":"keep"}}},"body_forced":{"mode":"replace","values":{"/data":{"action":"replace","value":{"a/b":[{"token":""}],"number":9007199254740993,"flag":false,"unset":null},"sensitive_paths":["/a~1b/0/token"]}}}}`
	preview, labels, err := FillProtectedInputs([]byte(proposal), nil)
	if err != nil || string(preview) != proposal || !slices.Equal(labels, []string{`fixed_headers · "X-Token"`, `body_forced · "/data" "/a~1b/0/token"`}) {
		t.Fatal("unexpected protected fields", labels, err)
	}
	raw, finalLabels, err := FillProtectedInputs([]byte(proposal), []string{"first", "second"})
	if err != nil || !slices.Equal(finalLabels, labels) {
		t.Fatal(err)
	}
	patch, err := ParsePatch(raw)
	if err != nil {
		t.Fatal(err)
	}
	entry := patch.BodyForced.Values["/data"]
	if string(patch.FixedHeaders.Values["X-Token"].Value) != `"first"` || patch.FixedHeaders.Values["X-Existing"].Action != "keep" || !slices.Equal(*entry.SensitivePaths, []string{"/a~1b/0/token"}) || string(entry.Value) != `{"a/b":[{"token":"second"}],"flag":false,"number":9007199254740993,"unset":null}` {
		t.Fatal("protected fields or unrelated input changed")
	}
	for _, inputs := range [][]string{{"one"}, {"", "two"}, {"one", "two", "three"}} {
		if _, _, err := FillProtectedInputs([]byte(proposal), inputs); err == nil {
			t.Fatal("invalid count or blank input accepted")
		}
	}
	for _, replacement := range []string{"/other", "/a~1b/01/token", "/number", "/flag", "/unset", "/a~1b/0", "/a~1b/0/token\",\"/a~1b/0/token"} {
		if _, _, err := FillProtectedInputs(json.RawMessage(strings.Replace(proposal, "/a~1b/0/token", replacement, 1)), nil); err == nil {
			t.Fatal("invalid selector accepted", replacement)
		}
	}
}
