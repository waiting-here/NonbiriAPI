package donation

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestUsesPageVisibleKeyBatch(t *testing.T) {
	e := newDonationTestEnv(t)
	e.seedUser(t, "", nil, true)
	level := int64(5)
	steward := e.seedUser(t, "use-page-steward", &level, false)
	owner := e.seedUser(t, "use-page-owner", nil, false)
	_, first := e.seedEndpointKey(t, owner, 'k')
	_, second := e.seedEndpointKey(t, owner, 'l')
	_, third := e.seedEndpointKey(t, owner, 'm')
	d := approvedResetDonation(t, e, owner, first, second, third)
	qualifyStandardDonation(t, e, d.ID)
	a, b, c := d.Keys[0].ID, d.Keys[1].ID, d.Keys[2].ID
	api := &httpAPI{service: e.service}
	read := func(role reviewerRole, actor int64, filter string, wantStatus int) Page[Use] {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/uses?page=1&page_size=100&"+filter, nil)
		r.SetPathValue("id", d.ID)
		w := httptest.NewRecorder()
		api.usesPageHandler(role)(w, r, UserPrincipal{UserID: actor})
		if w.Code != wantStatus {
			t.Fatalf("filter %q returned %d, want %d: %s", filter, w.Code, wantStatus, w.Body.String())
		}
		var result Page[Use]
		if wantStatus == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if w.Header().Get("Cache-Control") != "no-store" || result.Pagination == nil || result.Pagination.TotalItems != strconv.Itoa(len(result.Data)) {
				t.Fatalf("invalid response metadata: %+v", result.Pagination)
			}
		}
		return result
	}
	for _, who := range []struct {
		role  reviewerRole
		actor int64
	}{{recurringOwner, owner}, {reviewerAdmin, 0}, {reviewerSteward, steward}} {
		all := read(who.role, who.actor, "state=approved", http.StatusOK)
		var want, got []string
		seen := map[string]bool{}
		for _, use := range all.Data {
			seen[use.DonationKeyID] = true
			if use.DonationKeyID != b {
				want = append(want, use.ID)
			}
		}
		if !seen[a] || !seen[b] || !seen[c] {
			t.Fatalf("missing fixture members: %v", seen)
		}
		batch := read(who.role, who.actor, "state=approved&donation_key_ids="+c+"%2C"+a, http.StatusOK)
		for _, use := range batch.Data {
			got = append(got, use.ID)
			if (use.DonationKeyID != a && use.DonationKeyID != c) || (who.role == reviewerSteward && use.EndpointKeyID != nil) {
				t.Fatalf("unexpected key for role %v: %+v", who.role, use)
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("batch order %v, want %v", got, want)
		}
	}
	single := read(recurringOwner, owner, "donation_key_id="+b, http.StatusOK)
	mixed := read(recurringOwner, owner, "donation_key_ids="+b+",9223372036854775807", http.StatusOK)
	if len(single.Data) == 0 || !slices.EqualFunc(single.Data, mixed.Data, func(x, y Use) bool { return x.ID == y.ID }) {
		t.Fatal("an absent member must not expand the filter")
	}
	if page := read(recurringOwner, owner, "state=pending&donation_key_ids="+a+","+c, http.StatusOK); len(page.Data) != 0 {
		t.Fatal("state must apply to every member")
	}
	for _, filter := range []string{
		"donation_key_ids=", "donation_key_ids=0", "donation_key_ids=1,", "donation_key_ids=1,01",
		"donation_key_ids=1,%202", "donation_key_ids=1,1", "donation_key_ids=1&donation_key_ids=2",
		"donation_key_ids=1&donation_key_id=2", "donation_key_id=1,2", "donation_key_ids=9223372036854775808",
	} {
		read(recurringOwner, owner, filter, http.StatusBadRequest)
	}
	ids := make([]string, maxDonationKeys)
	for i := range ids {
		ids[i] = strconv.Itoa(i + 1)
	}
	filter := "donation_key_ids=" + strings.Join(ids, ",")
	read(recurringOwner, owner, filter, http.StatusOK)
	read(recurringOwner, owner, filter+",101", http.StatusBadRequest)
}
