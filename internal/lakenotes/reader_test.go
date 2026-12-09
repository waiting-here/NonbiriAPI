package lakenotes

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

func TestLakeReaderQuoteAndCurrentSessionAuthority(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	f.profile(t)
	writer, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	ctx, cancel := context.WithTimeout(f.ctx(f.user), 2*time.Second)
	defer cancel()
	quote, err := f.service.Quote(ctx, f.user, QuoteInput{GeneralToCoins, "2"})
	if err != nil || quote.SourceAmount != "14" {
		t.Fatalf("quote: %+v %v", quote, err)
	}
	adminCtx, adminCancel := context.WithTimeout(f.ctx(f.admin), 2*time.Second)
	defer adminCancel()
	if _, err = f.service.Periods(adminCtx, 1, 20); err != nil {
		t.Fatal(err)
	}
	if n := f.service.readDatabase.Stats().InUse; n != 0 {
		t.Fatalf("reader retained: %d", n)
	}
	if err = writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, err = f.database.Exec("DELETE FROM sessions WHERE user_id=?", f.user); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.Quote(ctx, f.user, QuoteInput{GeneralToCoins, "2"}); !errors.Is(err, authz.ErrUnauthorized) {
		t.Fatalf("revoked session quote: %v", err)
	}
}

func TestLakeProfileAndCastOnlyTakeWriterToPause(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	profile := f.profile(t)
	userCtx := f.ctx(f.user)
	start, err := f.service.Start(userCtx, f.user, testKey(27270), StartInput{profile.Revision})
	if err != nil {
		t.Fatal(err)
	}
	cast := start.Value.Cast
	writer, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	readCtx, cancel := context.WithTimeout(userCtx, 2*time.Second)
	defer cancel()
	for range 10 {
		view, err := f.service.Profile(readCtx, f.user)
		if err != nil || view.Cast == nil || view.Cast.Paused || view.Cast.ID != cast.ID {
			t.Fatalf("live profile: %+v %v", view.Cast, err)
		}
		saved, err := f.service.Cast(readCtx, f.user, cast.ID)
		if err != nil || saved.Cast.Revision != cast.Revision || saved.Cast.Paused {
			t.Fatalf("live cast: %v", err)
		}
	}
	f.now.Add(int64(LeaseDuration))
	blocked, stop := context.WithTimeout(userCtx, 45*time.Millisecond)
	defer stop()
	if _, err := f.service.Cast(blocked, f.user, cast.ID); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("due lease did not wait for its writer: %v", err)
	}
	if inUse := f.service.readDatabase.Stats().InUse; inUse != 0 {
		t.Fatalf("expiry promotion retained %d readers", inUse)
	}
	if err := writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	saved, err := f.service.Profile(userCtx, f.user)
	if err != nil || saved.Cast == nil || !saved.Cast.Paused || saved.Cast.Revision == cast.Revision {
		t.Fatalf("due lease was not paused: %+v %v", saved.Cast, err)
	}
	again, err := f.service.Cast(userCtx, f.user, cast.ID)
	if err != nil || again.Cast.Revision != saved.Cast.Revision || !again.Cast.Paused {
		t.Fatalf("repeated pause changed the lease: %v", err)
	}
}
