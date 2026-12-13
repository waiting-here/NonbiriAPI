package adminalerts

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestMaintenanceNoticesRespectReasonBytesAndKeepThePageUsable(t *testing.T) {
	e := newAlertTestEnvironment(t)
	ctx := t.Context()
	e.seedAlert(t, string(KindWorkerCheckpointFailed), "Cleanup", "lifecycle_retention_v1", nil, alertTestNow, false)
	const ref = "op_000000000000000000001A"
	for _, reason := range []string{strings.Repeat("&", 4096), strings.Repeat("🙂", 1024), "First\nSecond\tline\r\n\x00\x7f"} {
		body, err := json.Marshal(map[string]any{"role": "admin", "result": "enabled", "occurred_at": alertTestNow, "reason": reason})
		if err != nil {
			t.Fatal(err)
		}
		id := e.seedAlert(t, string(KindMaintenanceEnabled), string(body), ref, nil, alertTestNow, false)
		detail, err := e.repository.GetDetail(ctx, e.adminID, id)
		if err != nil {
			t.Fatal(err)
		}
		var raw map[string]any
		if strings.ContainsRune(detail.Alert.Message, '\x7f') || json.Unmarshal([]byte(detail.Alert.Message), &raw) != nil || raw["reason"] != reason {
			t.Fatal("technical message lost the original reason")
		}
		want := strings.NewReplacer("\x00", "�", "\x7f", "�").Replace(reason)
		if len(detail.OccurredFacts) != 2 || detail.OccurredFacts[1] != (AlertFact{Key: "reason", Value: want}) {
			t.Fatal("display reason was truncated or contained a control character")
		}
		if _, err := e.repository.SetResolved(ctx, e.adminID, id, true); err != nil {
			t.Fatal(err)
		}
	}
	page, err := e.repository.List(ctx, e.adminID, ListQuery{Limit: 20})
	if err != nil || len(page.Data) != 4 {
		t.Fatalf("mixed alert page size %d, err %v", len(page.Data), err)
	}
}

func TestMaintenanceEnvelopeExceptionIsBounded(t *testing.T) {
	body, _ := json.Marshal(maintenanceNotice{Role: "admin", Reason: strings.Repeat("&", 4097), Result: "enabled"})
	if _, ok := readMaintenanceNotice(string(body)); ok {
		t.Fatal("oversized reason")
	}
	body, _ = json.Marshal(maintenanceNotice{Role: "admin", Reason: strings.Repeat("&", 1024), Result: "enabled"})
	if _, err := projectAlert(rawAlert{id: 1, kind: string(KindWorkerCheckpointFailed), message: string(body)}); err == nil {
		t.Fatal("ordinary messages must keep their published bound")
	}
}
