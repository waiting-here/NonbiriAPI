package rewards

import (
	"errors"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
	whaleasset "github.com/waiting-here/NonbiriAPI/internal/whalehaven/assets"
)

func TestFundRecipientSelectionAcrossPages(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	// Create an exact 256-member page, one final member, an excluded
	// deletion and an administrator. No wallets are needed for this selection.
	if _, err := f.db.Exec(`WITH RECURSIVE members(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM members WHERE n<256)
INSERT INTO users(is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
SELECT 0,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),?,? FROM members`, f.at.Load(), f.at.Load()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("INSERT INTO user_deletion_markers(user_id) VALUES(?)", f.other); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE users SET is_banned=1 WHERE id IN (?,(SELECT max(id) FROM users))", f.user); err != nil {
		t.Fatal(err)
	}
	f.fund(t, 257)
	in := input("broadcast")
	in.Rewards = []rewardasset.Item{{Asset: "general", Quantity: "0.001"}}
	in = f.confirm(t, in, "257")
	p, err := f.s.Preview(ctx, f.admin, in)
	if err != nil || p.Matched != 257 || p.Banned != 2 || p.PreviewToken != in.PreviewToken {
		t.Fatal(p, err)
	}
	c := f.create(t, in, "long-list")
	if c.Matched != 257 || c.Pending != 257 || c.ReservedMilli != "257" || f.scalar(t, `SELECT count(*) FROM users u
 WHERE (u.is_admin=0 AND u.id<>?) <> EXISTS(SELECT 1 FROM reward_claims r WHERE r.user_id=u.id AND r.campaign_id=?)`, f.other, c.ID) != 0 {
		t.Fatal("wrong list", c)
	}
}

func TestFundTargetingMatchesAcrossPreviewDeliveryAndRedemption(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	start := f.at.Load()
	in := input("code")
	in.Rewards = append(in.Rewards, rewardasset.Item{Asset: "game", Quantity: "1.001"}, rewardasset.Item{Asset: "lake:gear:bambooPole", Quantity: "1"}, rewardasset.Item{Asset: whaleasset.Pearls, Quantity: "6"})
	seed := f.create(t, in, "mixed-assets")
	if _, err := f.s.Redeem(ctx, f.user, f.nextKey(), seed.Code); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE users SET level=4 WHERE id=?", f.user); err != nil {
		t.Fatal(err)
	}
	f.at.Store(start + 86400)
	conditions := Condition{Op: "and", Children: []Condition{
		{Op: "compare", Field: "level", Compare: "eq", Value: "4"},
		{Op: "compare", Field: "registered_at", Compare: "lte", Value: "1800000000"},
		{Op: "compare", Field: "registered_days", Compare: "eq", Value: "1"},
		{Op: "compare", Field: "donation", Compare: "eq", Value: "0"},
		{Op: "not", Children: []Condition{{Op: "compare", Field: "banned", Compare: "eq", Value: "true"}}},
	}}
	for _, item := range in.Rewards {
		conditions.Children = append(conditions.Children, Condition{Op: "compare", Field: "asset", Asset: item.Asset, Compare: "eq", Value: item.Quantity})
	}
	f.fund(t, 20250)
	offer := fundedCode(1)
	offer.Conditions = conditions
	code := f.create(t, f.confirm(t, offer, "10125"), "exact-code")
	broadcast := input("broadcast")
	broadcast.Conditions = conditions
	b := f.create(t, f.confirm(t, broadcast, "10125"), "exact-broadcast")
	if f.scalar(t, "SELECT user_id FROM reward_claims WHERE campaign_id=?", b.ID) != f.user {
		t.Fatal("wrong audience")
	}
	if _, err := f.s.Redeem(ctx, f.other, f.nextKey(), code.Code); !errors.Is(err, ErrConditions) {
		t.Fatal(err)
	}
	if _, err := f.s.Redeem(ctx, f.user, f.nextKey(), code.Code); err != nil {
		t.Fatal(err)
	}
	// Balances have changed since publication. Delivery must honor the frozen set.
	if n, err := f.s.ProcessBatch(ctx, 5); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if f.balance(t, f.user, ledger.General) != "30375" || f.balance(t, f.other, ledger.General) != "0" {
		t.Fatal("wrong award")
	}
	tx, err := f.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if receipts, err := f.s.ExportUserTx(ctx, tx, f.user, 10); err != nil || len(receipts) != 3 {
		t.Fatal(receipts, err)
	}
	if receipts, err := f.s.ExportUserTx(ctx, tx, f.other, 10); err != nil || len(receipts) != 0 {
		t.Fatal(receipts, err)
	}
}
