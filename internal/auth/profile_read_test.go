package auth

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

func TestProfileReadDoesNotQueueForUnchangedLevel(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	loginUser(t, f, "profile-reader", "")
	for _, level := range []int{1, 5} {
		t.Run(strconv.Itoa(level), func(t *testing.T) {
			if level == 5 {
				if _, err := f.store.DB().Exec(`UPDATE users SET level=5 WHERE id=1`); err != nil {
					t.Fatal(err)
				}
			}
			tx, err := f.store.DB().BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if _, err := tx.Exec(`UPDATE users SET username='pending' WHERE id=1`); err != nil {
				t.Fatal(err)
			}
			before := f.store.DB().Stats().WaitCount
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			got, err := f.runtime.readUserEnvelope(ctx, 1)
			if err != nil || got.User.Username != "Alice" || got.User.EffectiveLevel != level {
				t.Fatalf("read committed profile with busy writer: name=%q level=%d err=%v", got.User.Username, got.User.EffectiveLevel, err)
			}
			if f.store.DB().Stats().WaitCount != before || f.store.ReadDB().Stats().InUse != 0 {
				t.Fatal("profile waited for writer or kept the reader")
			}
		})
	}
}

func promotionFixture(t *testing.T) *runtimeFixture {
	t.Helper()
	f := newRuntimeFixture(t, nil)
	loginUser(t, f, "profile-promotion", "")
	for level, threshold := range map[int]string{2: "1000", 3: "2000", 4: "3000"} {
		if _, err := f.store.DB().Exec(`UPDATE site_config SET value=? WHERE key=?`, threshold, "level_threshold_"+strconv.Itoa(level)+"_milli"); err != nil {
			t.Fatal(err)
		}
	}
	amount, err := db.ParseU128Decimal("3000")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec(`UPDATE users SET level=NULL,auto_level=1,donation_credit_mag=?,revision=? WHERE id=1`, db.EncodeU128(amount), db.EncodeU128(db.U128{15: 7})); err != nil {
		t.Fatal(err)
	}
	return f
}

func checkStoredPromotion(t *testing.T, f *runtimeFixture, level int, revision byte) {
	t.Helper()
	var auto int
	var raw []byte
	if err := f.store.DB().QueryRow(`SELECT auto_level,revision FROM users WHERE id=1`).Scan(&auto, &raw); err != nil {
		t.Fatal(err)
	}
	got, err := db.DecodeU128(raw)
	if err != nil || auto != level || got != (db.U128{15: revision}) {
		t.Fatalf("auto=%d revision=%x err=%v", auto, raw, err)
	}
}

func TestProfileReadRechecksPromotionOnWriter(t *testing.T) {
	for _, tc := range []struct {
		name, change    string
		effective, auto int
		revision        byte
	}{
		{"two tabs", "", 4, 4, 8},
		{"manual level", `UPDATE users SET level=2 WHERE id=1`, 2, 1, 7},
		{"higher threshold", `UPDATE site_config SET value='4000' WHERE key='level_threshold_4_milli'`, 3, 3, 8},
		{"credit changed", `UPDATE users SET donation_credit_mag=zeroblob(16) WHERE id=1`, 1, 1, 7},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := promotionFixture(t)
			tx, err := f.store.DB().BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			type result struct {
				envelope UserEnvelope
				err      error
			}
			done := make(chan result, 2)
			for range 2 {
				before := f.store.DB().Stats().WaitCount
				go func() {
					envelope, err := f.runtime.readUserEnvelope(ctx, 1)
					done <- result{envelope, err}
				}()
				awaitSessionWriter(t, f.store.DB(), before, ctx)
			}
			if f.store.ReadDB().Stats().InUse != 0 {
				t.Fatal("profile kept a reader while waiting for promotion")
			}
			if tc.change != "" {
				if _, err := tx.Exec(tc.change); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := tx.Exec(`UPDATE users SET username='updated' WHERE id=1`); err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				got := <-done
				if got.err != nil || got.envelope.User.Username != "updated" || got.envelope.User.EffectiveLevel != tc.effective {
					t.Fatalf("stale profile after writer: name=%q level=%d err=%v", got.envelope.User.Username, got.envelope.User.EffectiveLevel, got.err)
				}
			}
			checkStoredPromotion(t, f, tc.auto, tc.revision)
		})
	}
}

func TestProfileReadPromotionRollback(t *testing.T) {
	f := promotionFixture(t)
	tx, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	before := f.store.DB().Stats().WaitCount
	go func() {
		_, err := f.runtime.readUserEnvelope(ctx, 1)
		done <- err
	}()
	awaitSessionWriter(t, f.store.DB(), before, ctx)
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled promotion", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	checkStoredPromotion(t, f, 1, 7)

	// Projection can still fail after the promotion update.
	if _, err := f.store.DB().Exec(`UPDATE site_config SET value='invalid' WHERE key='default_rpm_per_user'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.runtime.readUserEnvelope(t.Context(), 1); err == nil {
		t.Fatal("expected projection error")
	}
	checkStoredPromotion(t, f, 1, 7)
	if f.store.ReadDB().Stats().InUse != 0 || f.store.DB().Stats().InUse != 0 {
		t.Fatal("failed profile kept a connection")
	}
}
