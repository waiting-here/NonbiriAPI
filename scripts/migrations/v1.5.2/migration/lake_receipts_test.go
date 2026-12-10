package migration

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

func TestLakeReceiptKeepsExactNumbersAtSizeLimitAndRejectsTrailingData(t *testing.T) {
	released, err := os.ReadFile("testdata/lake-v150-common.json")
	if err != nil {
		t.Fatal(err)
	}
	var expected rules.Cast
	if err = json.Unmarshal(released, &expected); err != nil {
		t.Fatal(err)
	}
	view := map[string]any{"rules_id": lake150Rules, "state": json.RawMessage(released)}
	original := map[string]any{"profile": map[string]any{"rules_id": lake150Rules, "cast": view}, "cast": view, "number": json.RawMessage("9007199254740993"), "padding": ""}
	raw, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	original["padding"] = string(bytes.Repeat([]byte("s"), 65536-len(raw)))
	raw, err = json.Marshal(original)
	if err != nil || len(raw) != 65536 {
		t.Fatal(err, len(raw))
	}
	converted, err := projectLakeReceipt(raw)
	if err != nil || len(converted) > 65536 || !bytes.Contains(converted, []byte("9007199254740993")) {
		t.Fatal("oversized or imprecise reply", len(converted), err)
	}
	var saved struct {
		Cast    struct{ State rules.Cast }
		Profile struct{ Cast struct{ State rules.Cast } }
	}
	if err = json.Unmarshal(converted, &saved); err != nil {
		t.Fatal(err)
	}
	expected.RulesID = rules.RulesID
	expected.Snapshot.FollowHooks = 2
	if !reflect.DeepEqual(saved.Cast.State, expected) || !reflect.DeepEqual(saved.Profile.Cast.State, expected) {
		t.Fatal("different replay at the body-size boundary")
	}
	admin := []byte(`{"revision":"7","enabled":false}`)
	if b, err := projectLakeReceipt(admin); err != nil || b != nil {
		t.Fatal("unrelated admin receipt changed", err)
	}
	if _, err = projectLakeReceipt(append(admin, []byte(" {}")...)); err == nil {
		t.Fatal("accepted trailing data")
	}
	if _, err = projectLakeReceipt(bytes.ReplaceAll(raw, []byte(lake150Rules), []byte("unreleased"))); err == nil {
		t.Fatal("unknown rules accepted")
	}
}
