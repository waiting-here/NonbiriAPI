package lakenotes

import (
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	lakeconfig "github.com/waiting-here/NonbiriAPI/internal/lakenotes/config"
)

func TestSettingsReadCurrentValuesEvenAcrossRollback(t *testing.T) {
	f := newFixture(t)
	first := f.enable(t)
	ctx := f.ctx(f.user)
	initial := first.Exchanges[GeneralToCoins]
	next := initial
	next.SourceAmount = "14"
	first.Exchanges[GeneralToCoins] = next
	tx, err := f.database.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	set := func(key, value string) {
		t.Helper()
		if _, err := tx.Exec("UPDATE site_config SET value=? WHERE key=?", value, key); err != nil {
			t.Fatal(err)
		}
	}
	check := func(tx *sql.Tx, want ExchangeSetting, enabled bool, revision string) {
		t.Helper()
		got, err := f.service.settingsTx(ctx, tx)
		if err != nil || got.Enabled != enabled || got.Revision != revision || got.Exchanges[GeneralToCoins] != want {
			t.Fatalf("settings = %+v, err = %v", got, err)
		}
		delete(got.Exchanges, GeneralToCoins)
	}
	checkInvalid := func() {
		t.Helper()
		if _, err := f.service.settingsTx(ctx, tx); !errors.Is(err, game.ErrInvalidConfig) {
			t.Fatalf("expected invalid configuration, got %v", err)
		}
	}
	check(tx, initial, true, first.Revision)
	check(tx, initial, true, first.Revision)
	set(lakeconfig.EnabledKey, "0")
	check(tx, initial, false, first.Revision)
	set(lakeconfig.EnabledKey, "1")
	check(tx, initial, true, first.Revision)
	set(game.GamesEnabledKey, "0")
	checkInvalid()
	set(game.GamesEnabledKey, "1")
	set(lakeconfig.ExchangesKey, "{}")
	checkInvalid()
	raw := string(game.ConfigJSON(first.Exchanges))
	set(lakeconfig.ExchangesKey, raw)
	check(tx, next, true, first.Revision)
	if _, err = tx.Exec("UPDATE config_revisions SET revision=revision+1 WHERE domain='games'"); err != nil {
		t.Fatal(err)
	}
	old, err := strconv.Atoi(first.Revision)
	if err != nil {
		t.Fatal(err)
	}
	check(tx, next, true, strconv.Itoa(old+1))
	set(lakeconfig.ExchangesKey, raw+strings.Repeat(" ", 4096))
	check(tx, next, true, strconv.Itoa(old+1))
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	f.tx(t, func(another *sql.Tx) { check(another, initial, true, first.Revision) })
}

func TestCheckpointReadsChangedExchangeSettings(t *testing.T) {
	f := newFixture(t)
	first := f.enable(t)
	ctx := f.ctx(f.user)
	start, err := f.service.Start(ctx, f.user, testKey(5100), StartInput{f.profile(t).Revision})
	if err != nil {
		t.Fatal(err)
	}
	c := start.Value.Cast
	prior := first.Exchanges[CoinsToGame]
	next := prior
	next.DailySourceLimit = "210"
	first.Exchanges[CoinsToGame] = next
	updated, err := f.configure(first.Wire)
	if err != nil {
		t.Fatal(err)
	}
	updated.Exchanges[CoinsToGame] = prior
	f.now.Add(int64(time.Second))
	result, err := f.service.Checkpoint(ctx, f.user, c.ID, testKey(5101), checkpoint(c, 60))
	if err != nil {
		t.Fatal(err)
	}
	if got := result.Value.Profile.Settings; got.Exchanges[CoinsToGame] != next || got.Revision != updated.Revision || got.Revision == first.Revision {
		t.Fatalf("checkpoint returned stale settings: %+v", got)
	}
}

func TestSettingsHonorIndependentReadSnapshots(t *testing.T) {
	f := newFixture(t)
	first := f.enable(t)
	ctx := f.ctx(f.user)
	earlier, err := f.service.readDatabase.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer earlier.Rollback()
	old, err := f.service.settingsTx(ctx, earlier)
	if err != nil {
		t.Fatal(err)
	}
	prior := old.Exchanges[GeneralToCoins]
	change := prior
	change.SourceAmount = "21"
	first.Exchanges[GeneralToCoins] = change
	latest, err := f.configure(first.Wire)
	if err != nil {
		t.Fatal(err)
	}
	later, err := f.service.readDatabase.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer later.Rollback()
	var wg sync.WaitGroup
	read := func(tx *sql.Tx, revision string, expected ExchangeSetting) {
		defer wg.Done()
		for range 30 {
			settings, err := f.service.settingsTx(ctx, tx)
			if err != nil || settings.Revision != revision || settings.Exchanges[GeneralToCoins] != expected {
				t.Errorf("unexpected settings in snapshot %s: %+v, %v", revision, settings, err)
				return
			}
			delete(settings.Exchanges, GeneralToCoins)
		}
	}
	wg.Add(2)
	go read(earlier, first.Revision, prior)
	go read(later, latest.Revision, change)
	wg.Wait()
}
