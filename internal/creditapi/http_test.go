package creditapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

func TestHistoryQueryClosedBoundedAndCanonical(t *testing.T) {
	for _, query := range []string{"", "page_size=10", "request_id=req_AAAAAAAAAAAAAAAAAAAAAA", "page=9223372036854775807&page_size=100", "category=charity&direction=expense&from=0&to=253402300799"} {
		if _, err := parseFilter(query); err != nil {
			t.Fatalf("valid query %q: %v", query, err)
		}
	}
	for _, query := range []string{"request_id=", "request_id=req_bad", "request_id=op_AAAAAAAAAAAAAAAAAAAAAA", "request_id=req_AAAAAAAAAAAAAAAAAAAAAA&request_id=req_AAAAAAAAAAAAAAAAAAAAAA", "page=0", "page=-1", "page=01", "page=1&page=2", "page=9223372036854775808", "page_size=15", "page_size=101", "user_id=2", "category=private", "category=", "direction=both", "from=9&to=9", "from=10&to=9", "from=-1", "to=253402300800", "anchor=op_bad", "%zz=x", strings.Repeat("a", 2049)} {
		if _, err := parseFilter(query); err == nil {
			t.Fatalf("accepted %q", query)
		}
	}
}

func TestHistoryHandlerRejectsBodiesAndMissingIdentityBeforeRead(t *testing.T) {
	for _, tc := range []struct {
		body   string
		user   int64
		status int
	}{{"x", 1, 400}, {"", 0, 401}} {
		r := httptest.NewRequest(http.MethodGet, "/api/credits/history", strings.NewReader(tc.body))
		w := httptest.NewRecorder()
		handler(nil)(w, r, resources.UserPrincipal{UserID: tc.user})
		if w.Code != tc.status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("status/headers: %+v", w)
		}
	}
}

func TestHistoryReadPoolIncludesActivityAndRecoversFromCancellation(t *testing.T) {
	ctx := t.Context()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	defer vault.Close()
	path := filepath.Join(t.TempDir(), "credits.db")
	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	tx, err := store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES('credits','credits',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	if err != nil {
		t.Fatal(err)
	}
	user, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	wallet := func(asset ledger.Asset) (int64, int64) {
		a, err := ledger.CreateUserAssetAccount(ctx, tx, user, asset, now)
		if err != nil {
			t.Fatal(err)
		}
		e, err := ledger.CodedAssetAccount(ctx, tx, "external", asset)
		if err != nil {
			t.Fatal(err)
		}
		return a.ID, e.ID
	}
	general, extGeneral := wallet(ledger.General)
	game, extGame := wallet(ledger.Game)
	brush, extBrush := wallet(ledger.SketchBrush)
	meta := func() ledger.Meta {
		id, err := db.GenerateOpaqueID("op_")
		if err != nil {
			t.Fatal(err)
		}
		return ledger.Meta{OperationID: id, ActorUserID: user, CreatedAt: now}
	}
	apply := func(p ledger.Plan, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = ledger.Apply(ctx, tx, p); err != nil {
			t.Fatal(err)
		}
	}
	apply(ledger.NewCheckinAward(meta(), general, extGeneral, ledger.AmountFromMilli(1501)))
	apply(ledger.NewGameCheckinAward(meta(), game, extGame, ledger.AmountFromMilli(2500)))
	exchange := meta()
	apply(ledger.NewActivityExchange(exchange, general, extGeneral, brush, extBrush, ledger.SketchBrush, ledger.AmountFromMilli(500), ledger.AmountFromMilli(3000)))
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	read := func(ctx context.Context, query string, status int) ledger.HistoryPage {
		t.Helper()
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/credits/history?"+query, nil)
		w := httptest.NewRecorder()
		handler(store.ReadDB())(httperr.WithLanguage(w, "zh"), r, resources.UserPrincipal{UserID: user})
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("history: %d %s", w.Code, w.Body.String())
		}
		if status == http.StatusServiceUnavailable {
			want := "积分记录加载失败，请重试。"
			if ctx.Err() == context.DeadlineExceeded {
				want = "积分记录查询超时，请稍后重试。"
			}
			if !strings.Contains(w.Body.String(), want) {
				t.Fatalf("history failure: %s", w.Body.String())
			}
		}
		var p ledger.HistoryPage
		if status == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
				t.Fatal(err)
			}
		}
		return p
	}
	timedOut, stop := context.WithDeadline(ctx, time.Now().Add(-time.Second))
	defer stop()
	read(timedOut, "asset_type=all", http.StatusServiceUnavailable)
	expired, cancel := context.WithCancel(ctx)
	cancel()
	read(expired, "asset_type=all", http.StatusServiceUnavailable)
	p := read(ctx, "asset_type=all", http.StatusOK)
	if p.CurrentBalance != "1.001" || p.GameBalance != "2.5" || p.Total != "4" || len(p.Data) != 4 || p.Anchor == nil || *p.Anchor != exchange.OperationID ||
		p.Data[0].OperationID != exchange.OperationID || p.Data[1].OperationID != exchange.OperationID || p.Data[0].Line <= p.Data[1].Line {
		t.Fatalf("wallet snapshot: %+v", p)
	}
	const reqID = "req_AAAAAAAAAAAAAAAAAAAAAA"
	missingLink := read(ctx, "asset_type=all&request_id="+reqID, http.StatusOK)
	if missingLink.Total != "0" || len(missingLink.Data) != 0 || missingLink.CurrentBalance != p.CurrentBalance {
		t.Fatalf("an unmatched request must not return other wallet entries: %+v", missingLink)
	}
	read(ctx, "request_id="+reqID+"&request_id="+reqID, http.StatusBadRequest)
	single := read(ctx, "asset_type=sketch_brush&direction=income&category=picture_book&anchor="+*p.Anchor, http.StatusOK)
	if single.Total != "1" || len(single.Data) != 1 || single.Data[0].Delta != "3" || single.Data[0].Asset != ledger.SketchBrush {
		t.Fatalf("brush: %+v", single)
	}
	missing := read(ctx, "asset_type=sketch_paper", http.StatusOK)
	if missing.Total != "0" || len(missing.Data) != 0 || missing.Anchor != nil || missing.CurrentBalance != "1.001" {
		t.Fatalf("absent wallet: %+v", missing)
	}

	// A structurally valid row with a mismatched audit source is a data
	// failure. It must not turn into a timeout or a partial wallet snapshot.
	badID := meta().OperationID
	if _, err := store.DB().Exec(`INSERT INTO credit_operations(id,ledger_seq,kind,source_type,source_id,source_seq,donation_credit_delta_sign,donation_credit_delta_mag,created_at)
 VALUES(?,4,'checkin_award','operation',?,zeroblob(16),0,zeroblob(16),?)`, badID, exchange.OperationID, now); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DB().Exec(`INSERT INTO credit_entries(operation_id,line_no,account_id,account_kind_snapshot,delta_sign,delta_mag)
 VALUES(?,0,?,'user',1,nbi_u128(1))`, badID, general); err != nil {
		t.Fatal(err)
	}
	read(ctx, "asset_type=all", http.StatusServiceUnavailable)
	if gameOnly := read(ctx, "asset_type=game", http.StatusOK); gameOnly.Total != "1" || gameOnly.GameBalance != "2.5" {
		t.Fatalf("game: %+v", gameOnly)
	}
}
