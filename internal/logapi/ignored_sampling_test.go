package logapi

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestIgnoredParametersRolesExportsAndLegacy(t *testing.T) {
	f := newNumberedLogFixture(t)
	f.mustExec("UPDATE request_logs SET ignored_sampling=35 WHERE id IN (1,2)")
	f.mustExec("INSERT INTO request_attempt_service_facts(claim_id,native_service_bit,ignored_sampling) VALUES(?,1,3),(?,1,33)", logOpaqueID("clm_", 11), logOpaqueID("clm_", 12))
	ctx := t.Context()
	self, err := f.repo.GetUser(ctx, logUserOne, f.selfID, AttemptFilter{})
	if err != nil {
		t.Fatal(err)
	}
	s := self.(UserSelfLogDetail)
	admin, err := f.repo.GetAdmin(ctx, f.selfID, AttemptFilter{})
	if err != nil {
		t.Fatal(err)
	}
	steward, err := f.repo.GetSteward(ctx, 999, f.selfID, AttemptFilter{}, allowLogStewardRead{})
	if err != nil {
		t.Fatal(err)
	}
	charity, err := f.repo.GetUser(ctx, logUserOne, f.charityID, AttemptFilter{})
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(charity)
	if err != nil || bytes.Contains(body, []byte("attempt_seq")) || bytes.Contains(body, []byte("charity-up-")) {
		t.Fatalf("unexpected public source: %s %v", body, err)
	}
	want := []string{"presence_penalty", "frequency_penalty", "seed"}
	for _, fields := range []RejectionFields{s.Request.RejectionFields, admin.Request.RejectionFields, steward.Request.RejectionFields, charity.(UserCharityLogDetail).Request.RejectionFields} {
		if fields.AutoIgnoreUnsupportedParameters == nil || !*fields.AutoIgnoreUnsupportedParameters || !reflect.DeepEqual(fields.IgnoredParameters, &IgnoredParameters{Count: 3, Names: want}) {
			t.Fatalf("bad summary %+v", fields)
		}
	}
	for i, names := range [][]string{want[:2], {"presence_penalty", "seed"}} {
		for _, fact := range []*IgnoredParameters{s.Attempts.Data[i].IgnoredParameters, admin.Attempts.Data[i].IgnoredParameters, steward.Attempts.Data[i].IgnoredParameters} {
			if !reflect.DeepEqual(fact, &IgnoredParameters{Count: 2, Names: names}) {
				t.Fatalf("attempt %d: %+v", i, fact)
			}
		}
	}
	users, err := f.repo.ExportUser(ctx, logUserOne, ListFilter{})
	if err != nil {
		t.Fatal(err)
	}
	admins, err := f.repo.ExportAdmin(ctx, ListFilter{})
	if err != nil {
		t.Fatal(err)
	}
	check := func(data []byte, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		rows, err := csv.NewReader(bytes.NewReader(data)).ReadAll()
		if err != nil {
			t.Fatal(err)
		}
		col := slices.Index(rows[0], "auto_ignore_unsupported_parameters")
		if col < 0 {
			t.Fatal("missing sampling columns")
		}
		seen := false
		for _, row := range rows[1:] {
			if !slices.Contains(row, f.selfID) {
				continue
			}
			seen = true
			if row[col] != "true" || row[col+1] != "3" || row[col+2] != `["presence_penalty","frequency_penalty","seed"]` {
				t.Fatal(row)
			}
		}
		if !seen {
			t.Fatal("missing own request")
		}
	}
	check(MarshalUserCSV(users))
	check(MarshalAdminCSV(admins))
	for _, tc := range []struct {
		mask    any
		enabled *bool
		count   *IgnoredParameters
	}{{nil, nil, nil}, {-1, new(false), nil}, {0, new(true), &IgnoredParameters{Names: []string{}}}} {
		f.mustExec("UPDATE request_logs SET ignored_sampling=? WHERE id=2", tc.mask)
		current, err := f.repo.GetUser(ctx, logUserOne, f.charityID, AttemptFilter{})
		if err != nil {
			t.Fatal(err)
		}
		r := current.(UserCharityLogDetail).Request
		if !reflect.DeepEqual(r.AutoIgnoreUnsupportedParameters, tc.enabled) || !reflect.DeepEqual(r.IgnoredParameters, tc.count) {
			t.Fatalf("bad legacy state %+v", r)
		}
		encoded, _ := json.Marshal(current)
		if tc.count == nil && strings.Contains(string(encoded), "ignored_parameters") {
			t.Fatal("inferred fields")
		}
	}
}
