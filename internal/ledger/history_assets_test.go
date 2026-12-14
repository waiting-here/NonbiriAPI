package ledger

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"testing"
)

func TestHistoryAndExportKeepBothAssetsWithinOneOperation(t *testing.T) {
	store := openLedgerTestStore(t)
	ctx := context.Background()
	tx := beginLedgerTestTx(t, store.DB())
	defer tx.Rollback()
	user, general := seedHistoryUser(t, tx, "wallet-history")
	game, err := UserAssetAccount(ctx, tx, user, Game)
	if err != nil {
		t.Fatal(err)
	}
	extGeneral, err := CodedAccount(ctx, tx, "external")
	if err != nil {
		t.Fatal(err)
	}
	extGame, err := CodedAssetAccount(ctx, tx, "external", Game)
	if err != nil {
		t.Fatal(err)
	}
	apply := func(plan Plan, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Apply(ctx, tx, plan); err != nil {
			t.Fatal(err)
		}
	}
	generalID := mustLedgerID(t, "op_")
	apply(NewCheckinAward(Meta{OperationID: generalID, ActorUserID: user, CreatedAt: ledgerTestNow}, general.ID, extGeneral.ID, AmountFromMilli(1500)))
	apply(NewGameCheckinAward(Meta{OperationID: mustLedgerID(t, "op_"), ActorUserID: user, CreatedAt: ledgerTestNow}, game.ID, extGame.ID, AmountFromMilli(2500)))
	before, err := UserHistory(ctx, tx, user, ledgerTestNow, HistoryFilter{Page: 1, PageSize: 10, Asset: "all"})
	if err != nil || before.CurrentBalance != "1.5" || before.GameBalance != "2.5" {
		t.Fatalf("wallets: %+v %v", before, err)
	}
	mixedID := mustLedgerID(t, "op_")
	apply(NewWalletsDeleteZero(Meta{OperationID: mixedID, ActorUserID: user, CreatedAt: ledgerTestNow}, AccountPair{General: general.ID, Game: game.ID}, AccountPair{General: extGeneral.ID, Game: extGame.ID}))
	all, err := UserHistory(ctx, tx, user, ledgerTestNow, HistoryFilter{Page: 1, PageSize: 10, Asset: "all"})
	if err != nil || all.Total != "4" || len(all.Data) != 4 || all.Anchor == nil || *all.Anchor != mixedID {
		t.Fatalf("all: %+v %v", all, err)
	}
	if all.Data[0].OperationID != mixedID || all.Data[1].OperationID != mixedID ||
		all.Data[0].Asset == all.Data[1].Asset || all.Data[0].Line == all.Data[1].Line {
		t.Fatalf("mixed lines: %+v", all.Data)
	}
	for _, asset := range []string{"", "general", "game"} {
		page, err := UserHistory(ctx, tx, user, ledgerTestNow, HistoryFilter{Page: 1, PageSize: 10, Asset: asset, Anchor: mixedID})
		if err != nil || page.Total != "2" || len(page.Data) != 2 {
			t.Fatalf("filter %q: %+v %v", asset, page, err)
		}
		want := General
		if asset == "game" {
			want = Game
		}
		for _, entry := range page.Data {
			if entry.Asset != want {
				t.Fatalf("wrong asset: %+v", entry)
			}
		}
	}
	if _, err := UserHistory(ctx, tx, user, ledgerTestNow, HistoryFilter{Page: 1, PageSize: 10, Asset: "game", Anchor: generalID}); !errors.Is(err, ErrInvalidHistory) {
		t.Fatalf("foreign-asset anchor: %v", err)
	}
	entries, err := ExportUserEntries(ctx, tx, user, ledgerTestNow+10, 4)
	if err != nil || len(entries) != 4 {
		t.Fatalf("export: %+v %v", entries, err)
	}
	counts := map[Asset]int{}
	for _, entry := range entries {
		counts[entry.Asset]++
	}
	if counts[General] != 2 || counts[Game] != 2 {
		t.Fatalf("export asset counts: %v", counts)
	}
	if _, err := ExportUserEntries(ctx, tx, user, ledgerTestNow+10, 3); !errors.Is(err, ErrExportTooLarge) {
		t.Fatalf("combined export limit: %v", err)
	}
	// A recreated wallet cannot inherit a detached line or its anchor.
	if _, err := tx.ExecContext(ctx, `DELETE FROM credit_accounts WHERE id=?`, game.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateUserAssetAccount(ctx, tx, user, Game, ledgerTestNow); err != nil {
		t.Fatal(err)
	}
	filter := HistoryFilter{Page: 1, PageSize: 10, Asset: "game", Anchor: mixedID}
	if _, err := UserHistory(ctx, tx, user, ledgerTestNow, filter); !errors.Is(err, ErrInvalidHistory) {
		t.Fatalf("detached wallet anchor: %v", err)
	}
	filter.Asset = "all"
	remaining, err := UserHistory(ctx, tx, user, ledgerTestNow, filter)
	if err != nil || remaining.Total != "2" || len(remaining.Data) != 2 || remaining.Data[0].OperationID != mixedID || remaining.Data[0].Asset != General {
		t.Fatalf("remaining wallet lines: %+v, %v", remaining, err)
	}
}

func TestHistoryAcrossWalletsMatchesLedgerDuringLateCredit(t *testing.T) {
	store := openLedgerTestStore(t)
	ctx := t.Context()
	writer := beginLedgerTestTx(t, store.DB())
	user, general := seedHistoryUser(t, writer, "cross-wallet-pages")
	asset := func(kind Asset) (Account, Account) {
		t.Helper()
		wallet, err := CreateUserAssetAccount(ctx, writer, user, kind, ledgerTestNow)
		if err != nil {
			t.Fatal(err)
		}
		external, err := CodedAssetAccount(ctx, writer, "external", kind)
		if err != nil {
			t.Fatal(err)
		}
		return wallet, external
	}
	_, extGeneral := asset(General)
	game, extGame := asset(Game)
	paper, extPaper := asset(SketchPaper)
	brush, extBrush := asset(SketchBrush)
	meta := func(at int64) Meta {
		return Meta{OperationID: mustLedgerID(t, "op_"), ActorUserID: user, CreatedAt: at}
	}
	write := func(plan Plan, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Apply(ctx, writer, plan); err != nil {
			t.Fatal(err)
		}
	}
	cutoff := ledgerTestNow - DetailRetentionSeconds
	write(NewCheckinAward(meta(cutoff+1), general.ID, extGeneral.ID, AmountFromMilli(1000)))
	for i := range 13 {
		wallet, ext := paper, extPaper
		if i%2 == 0 {
			wallet, ext = brush, extBrush
		}
		write(NewActivityExchange(meta(ledgerTestNow-int64(i)), general.ID, extGeneral.ID, wallet.ID, ext.ID, wallet.Asset, AmountFromMilli(10), AmountFromMilli(1000)))
	}
	write(NewGameCheckinAward(meta(ledgerTestNow), game.ID, extGame.ID, AmountFromMilli(5)))
	expired := meta(cutoff)
	write(NewGameCheckinAward(expired, game.ID, extGame.ID, AmountFromMilli(5)))
	if err := writer.Commit(); err != nil {
		t.Fatal(err)
	}

	// The leading visible game line puts the two legs of an exchange on
	// opposite sides of the first page boundary.
	reader := beginLedgerTestTx(t, store.ReadDB())
	read := func(tx *sql.Tx, f HistoryFilter, now int64) HistoryPage {
		t.Helper()
		p, err := UserHistory(ctx, tx, user, now, f)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	filter := HistoryFilter{Asset: "all", PageSize: 10, Page: 1}
	first := read(reader, filter, ledgerTestNow)
	if first.Anchor == nil || *first.Anchor != expired.OperationID || first.Total != "28" || first.CurrentBalance != "0.87" {
		t.Fatalf("initial snapshot: %+v", first)
	}
	writer = beginLedgerTestTx(t, store.DB())
	late := meta(ledgerTestNow - 50)
	write(NewCheckinAward(late, general.ID, extGeneral.ID, AmountFromMilli(200)))
	if err := writer.Commit(); err != nil {
		t.Fatal(err)
	}
	// The already-open reader still sees the old balances and anchor.
	still := read(reader, filter, ledgerTestNow)
	if still.CurrentBalance != first.CurrentBalance || still.Anchor == nil || *still.Anchor != *first.Anchor {
		t.Fatalf("open snapshot changed: %+v", still)
	}
	if err := reader.Commit(); err != nil {
		t.Fatal(err)
	}
	reader = beginLedgerTestTx(t, store.ReadDB())
	fresh := read(reader, filter, ledgerTestNow)
	if fresh.Anchor == nil || *fresh.Anchor != late.OperationID || fresh.Total != "29" || fresh.CurrentBalance != "1.07" {
		t.Fatalf("late credit missing: %+v", fresh)
	}

	// Independently enumerate authoritative lines for the old anchor, without
	// the history projection or its count, merge, or pagination implementation.
	filter.Anchor = *first.Anchor
	rows, err := reader.QueryContext(ctx, `SELECT e.operation_id,e.line_no FROM credit_entries e
JOIN credit_accounts a ON a.id=e.account_id JOIN credit_operations o ON o.id=e.operation_id
WHERE a.kind='user' AND a.user_id=? AND e.account_kind_snapshot='user' AND e.delta_sign<>0
AND o.created_at>? AND o.ledger_seq<=(SELECT ledger_seq FROM credit_operations WHERE id=?)
ORDER BY o.ledger_seq DESC,e.line_no DESC`, user, cutoff, filter.Anchor)
	if err != nil {
		t.Fatal(err)
	}
	type key struct {
		op   string
		line int
	}
	var want, got []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.op, &k.line); err != nil {
			t.Fatal(err)
		}
		want = append(want, k)
	}
	if err := rows.Close(); err != nil {
		t.Fatal(err)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for page := int64(1); page <= 3; page++ {
		filter.Page = page
		p := read(reader, filter, ledgerTestNow)
		if p.Anchor == nil || *p.Anchor != filter.Anchor || p.Page != strconv.FormatInt(page, 10) || p.TotalPages != "3" || p.Total != strconv.Itoa(len(want)) || p.CurrentBalance != fresh.CurrentBalance {
			t.Fatalf("anchored page: %+v", p)
		}
		for _, row := range p.Data {
			got = append(got, key{row.OperationID, row.Line})
		}
	}
	if !slices.Equal(got, want) || got[9].op != got[10].op {
		t.Fatalf("paged keys %v, ledger keys %v", got, want)
	}
	// Retention advances even while the sequence anchor remains fixed.
	boundary := read(reader, filter, ledgerTestNow+1)
	if boundary.Total != "27" || boundary.Anchor == nil || *boundary.Anchor != filter.Anchor {
		t.Fatalf("retention boundary: %+v", boundary)
	}
}
