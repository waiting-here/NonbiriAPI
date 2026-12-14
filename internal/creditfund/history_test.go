package creditfund

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

func TestHistoryOnlyAttributesCommittedManualChange(t *testing.T) {
	s, admin, _ := testService(t)
	log := managementlog.New(s.db, s.read)
	handler := log.Wrap(http.MethodPost, Route, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		must(t, managementlog.SetIdentity(r.Context(), s.db, admin, managementlog.SourceWeb))
		s.ServeAdmin(w, r, admin)
	}))
	save(t, s, admin, cash("issue", ledger.General, "100000"))
	queue(t, s, 80000, 0)
	before := status(t, s, admin)
	body := fmt.Sprintf(`{"revision":%d,"action":"issue","asset":"general","amount_milli":"10000","reason":"test"}`, before.Revision)
	action := "issue"
	post := func(key string, code int) managementlog.Item {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, Route, strings.NewReader(body))
		r.Header.Set("Idempotency-Key", "admin-credit-fund-tx-"+key)
		r.Header.Set("Content-Type", "application/json")
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: %d %s", key, w.Code, w.Body.String())
		}
		var row managementlog.Item
		var changes, details string
		must(t, s.read.QueryRow(`SELECT action,target_kind,target_id,outcome,changes,details FROM management_operation_items ORDER BY operation_id DESC LIMIT 1`).
			Scan(&row.Action, &row.TargetKind, &row.TargetID, &row.Outcome, &changes, &details))
		must(t, json.Unmarshal([]byte(changes), &row.Changes))
		must(t, json.Unmarshal([]byte(details), &row.Details))
		if row.Action != action || row.TargetKind != "credit_fund" || len(row.Details.Impacts) != 0 || len(row.Details.Related) != 0 {
			t.Fatalf("unexpected history for %s: %+v", key, row)
		}
		return row
	}
	_, err := s.db.Exec(`CREATE TRIGGER interrupt_receipt BEFORE UPDATE OF state ON idempotency_records
		WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
	must(t, err)
	failed := post("receipt", http.StatusServiceUnavailable)
	if failed.Outcome != managementlog.Failed || failed.TargetID != "" || len(failed.Changes) != 0 || failed.Details.State != "" || status(t, s, admin) != before {
		t.Fatalf("uncommitted change: %+v", failed)
	}
	_, err = s.db.Exec("DROP TRIGGER interrupt_receipt")
	must(t, err)
	item := post("receipt", http.StatusOK)
	if item.Outcome != managementlog.Succeeded || item.TargetID == "" || item.Details.State != "updated" ||
		len(item.Changes) != 1 || item.Changes[0].Before == nil || *item.Changes[0].Before != "20000" ||
		item.Changes[0].After == nil || *item.Changes[0].After != "30000" {
		t.Fatalf("manual delta includes unrelated retirement: %+v", item)
	}
	stale := post("conflict", http.StatusConflict)
	if stale.Outcome != managementlog.Rejected || stale.TargetID != "" || len(stale.Changes) != 0 {
		t.Fatalf("rejected adjustment: %+v", stale)
	}
	action = "pool_transfer"
	for _, kind := range []string{"welfare", "thursday"} {
		move := poolMove(status(t, s, admin), kind, true, "11")
		encoded, err := json.Marshal(move)
		must(t, err)
		body = string(encoded)
		item := post(kind, http.StatusOK)
		if item.Outcome != managementlog.Succeeded || item.TargetID == "" || len(item.Changes) != 2 ||
			item.Changes[0].Field != "platform_general_milli" || item.Changes[1].Field != kind+"_milli" ||
			item.Changes[1].Unit != "milli_credits" || item.Changes[1].Before == nil || *item.Changes[1].Before != "0" ||
			item.Changes[1].After == nil || *item.Changes[1].After != "11" {
			t.Fatalf("pool history: %+v", item)
		}
	}
	reconcile(t, s)
}
