package logapi

import (
	"bytes"
	"encoding/csv"
	"errors"
	"slices"
	"testing"
	"time"
)

func TestCharityChargeOutlivesLedgerDetails(t *testing.T) {
	f := newLogFixture(t)
	ctx := t.Context()
	// The request started at 200 and completed at 220. Its ledger entries
	// can expire 20 seconds before the log does.
	f.mustExec(`INSERT INTO charity_reservations(logical_request_id,user_charge_milli) VALUES(?,12345)`, f.charityID)
	f.mustExec(`INSERT INTO credit_operations(id,source_type,source_id,kind,ledger_seq)
 VALUES('op-charity','logical_request',?,'charity_settle',2)`, f.charityID)
	f.mustExec(`INSERT INTO credit_entries(operation_id,delta_mag,account_kind_snapshot,delta_sign,line_no)
 VALUES('op-charity',?,'platform',1,2)`, logMagnitude(12345))
	const want = "12.345"
	before, err := f.repo.GetAdmin(ctx, f.charityID, AttemptFilter{})
	if err != nil || before.Request.Usage.Charge != want {
		t.Fatalf("charge before compaction = %q, %v", before.Request.Usage.Charge, err)
	}
	f.clock.Advance(time.Duration(requestLogRetentionSeconds+219-f.clock.Now().Unix()) * time.Second)
	f.mustExec(`DELETE FROM credit_entries WHERE operation_id='op-charity'`)
	filter := ListFilter{From: new(int64(200)), To: new(int64(221))}
	auth := allowLogStewardRead{}
	user, err := f.repo.ListUser(ctx, logUserOne, filter)
	if err != nil || len(user.Data) != 1 || user.Data[0].(UserCharityLogRow).Usage.Charge != want {
		t.Fatalf("user list = %+v, %v", user.Data, err)
	}
	admin, err := f.repo.ListAdmin(ctx, filter)
	if err != nil || len(admin.Data) != 1 || admin.Data[0].Usage.Charge != want {
		t.Fatalf("admin list = %+v, %v", admin.Data, err)
	}
	steward, err := f.repo.ListSteward(ctx, 700, filter, auth)
	if err != nil || len(steward.Data) != 1 || steward.Data[0].Usage.Charge != want {
		t.Fatalf("steward list = %+v, %v", steward.Data, err)
	}
	owner, err := f.repo.GetUser(ctx, logUserOne, f.charityID, AttemptFilter{})
	if err != nil || owner.(UserCharityLogDetail).Request.Usage.Charge != want {
		t.Fatalf("user detail = %+v, %v", owner, err)
	}
	adminDetail, err := f.repo.GetAdmin(ctx, f.charityID, AttemptFilter{})
	if err != nil || adminDetail.Request.Usage.Charge != want {
		t.Fatalf("admin detail = %q, %v", adminDetail.Request.Usage.Charge, err)
	}
	stewardDetail, err := f.repo.GetSteward(ctx, 700, f.charityID, AttemptFilter{}, auth)
	if err != nil || stewardDetail.Request.Usage.Charge != want {
		t.Fatalf("steward detail = %q, %v", stewardDetail.Request.Usage.Charge, err)
	}

	checkCSV := func(body []byte, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		rows, err := csv.NewReader(bytes.NewReader(body)).ReadAll()
		if err != nil || len(rows) != 2 {
			t.Fatalf("export rows = %d, %v", len(rows), err)
		}
		i := slices.Index(rows[0], "charge")
		if i < 0 || rows[1][0] != f.charityID || rows[1][i] != want {
			t.Fatalf("CSV charge for %s = %v", f.charityID, rows)
		}
	}
	userRows, err := f.repo.ExportUser(ctx, logUserOne, filter)
	if err != nil {
		t.Fatal(err)
	}
	checkCSV(MarshalUserCSV(userRows))
	adminRows, err := f.repo.ExportAdmin(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	checkCSV(MarshalAdminCSV(adminRows))
	stewardRows, err := f.repo.ExportSteward(ctx, 700, filter, auth)
	if err != nil {
		t.Fatal(err)
	}
	checkCSV(MarshalAdminCSV(stewardRows))

	f.clock.Advance(time.Second)
	if _, err := f.repo.GetUser(ctx, logUserOne, f.charityID, AttemptFilter{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("reservation extended log retention: %v", err)
	}
}
