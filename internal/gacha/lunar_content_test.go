package gacha

import (
	"errors"
	"slices"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/artwork"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
)

func TestLunarSpecialsAreIndependentUnscheduledSingles(t *testing.T) {
	for _, tc := range []struct {
		theme, id, design string
		rating            artwork.ContentRating
	}{
		{"v", "v-glm", "ink-spring", artwork.General},
		{"w", "w-claude", "paper-pair", artwork.General},
		{"x", "x-chatgpt", "bell-call", artwork.General},
		{"y", "y-deepseek", "star-river", artwork.General},
		{"z", "z-gemini", "first-spring", artwork.General},
		{"aa", "aa-glm", "palm-seal", artwork.R18},
		{"ab", "ab-claude", "after-midnight", artwork.R18},
		{"ac", "ac-chatgpt", "hush-bell", artwork.R18},
		{"ad", "ad-deepseek", "spring-tide", artwork.R18},
		{"ae", "ae-gemini", "star-embrace", artwork.R18},
	} {
		t.Run(tc.design, func(t *testing.T) {
			card := cardsByID[tc.id]
			if card.Theme != tc.theme || card.Appearance != tc.design || card.Rarity != SP || card.Source != "limited" {
				t.Fatal("wrong card or unlock", card)
			}
			var pool Pool
			for _, preset := range defaultPresets.Presets {
				if preset.ID == tc.design {
					pool = preset.Pool
				}
			}
			if pool.Cover != tc.theme || pool.Kind != "limited" || !slices.Equal(pool.Featured, []string{tc.id}) ||
				pool.Published || pool.Paused || pool.StartsAt != nil || pool.EndsAt != nil || pool.Rules != spRules() {
				t.Fatal("unexpected pool template", pool)
			}
			pity := freshPity(pool.Rules)
			pity.SSR, pity.SSRMisses, pity.SSRFeatured = pity.SSRLimit-1, 2, true
			item, after, err := drawOne(pool.Rules, pity, pool.Featured, func(n int) (int, error) { return n - 1, nil }, false)
			if err != nil || item.CardID != tc.id || after.SSRMisses != 0 || after.SSRFeatured {
				t.Fatal("inherited SP guarantee", item, after, err)
			}

			for _, key := range []string{"card:" + tc.id, "illustration:" + tc.theme, "cover:" + tc.theme, "appearance:" + tc.design} {
				if got, ok := artwork.Rating(key); !ok || got != tc.rating {
					t.Errorf("%s rated %q, want %q", key, got, tc.rating)
				}
			}
			files := []string{"thumbs/" + tc.id + ".webp"}
			for _, prefix := range []string{"", "hires/"} {
				for _, path := range []string{
					"cards/" + tc.id + ".webp", "groups/" + tc.theme + ".webp", "covers/" + tc.theme + ".webp",
					"appearances/" + tc.design + "-light.webp", "appearances/" + tc.design + "-dark.webp",
					"motion/" + tc.id + "/hero.webp", "moment/" + tc.id + "/shadow.webp",
				} {
					files = append(files, prefix+path)
				}
			}
			for _, path := range files {
				if got, ok := artwork.AssetRating(path); !ok || got != tc.rating {
					t.Errorf("%s rated %q, want %q", path, got, tc.rating)
				}
			}
		})
	}
}

func TestLunarRegularAndRatedEditionsUnlockSeparately(t *testing.T) {
	f := newFixture(t)
	f.enter(t)
	service := newAppearanceService(t, f, nil)
	state, err := f.s.State(t.Context(), f.user)
	if err != nil || slices.Contains(state.VisibleThemes, "w") || slices.Contains(state.VisibleThemes, "ab") {
		t.Fatal("catalogue leaked an unpublished theme", state.VisibleThemes, err)
	}
	f.exec(t, "UPDATE gacha_profiles SET ssr_shards=9 WHERE user_id=?", f.user)
	buy := Action{Action: "redeem", Product: "w-claude", Revision: 1}
	if _, err = f.act(f.user, "unpublished-single", buy); !errors.Is(err, ErrClosed) {
		t.Fatal("unpublished redemption", err)
	}
	f.pool(t, "Paper Cut for Two", spRules(), "w-claude")
	purchase, err := f.act(f.user, "regular-single", buy)
	if err != nil || purchase.Snapshot.Fragments[SSR] != 0 || purchase.Snapshot.Owned["w-claude"].Source != "shop" {
		t.Fatal("regular SP redemption", purchase.Snapshot.Owned, err)
	}
	regular, err := service.Select(t.Context(), f.user, "paper-pair", "")
	if err != nil || !slices.Contains(regular.Moments, "illustration:w") || slices.Contains(regular.Visible, "after-midnight") || slices.Contains(regular.Moments, "illustration:ab") {
		t.Fatal("edition crossover", regular, err)
	}

	// A gift can arrive before the paired pool opens, including while art is disabled.
	tx, err := f.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	gift, err := GrantRewardTx(t.Context(), tx, f.user, f.at.Load(), rewardasset.Item{Asset: "gacha:card:ab-claude", Quantity: "2"})
	if err != nil || gift.Granted != "1" || gift.Converted == nil || gift.Converted.Asset != "gacha:shard:SSR" || gift.Converted.Quantity != "1" {
		t.Fatal("duplicate SP gift", gift, err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	held, err := service.State(t.Context(), f.user)
	if err != nil || held.Selected != "paper-pair" || !slices.Contains(held.Unlocked, "after-midnight") ||
		!slices.Contains(held.Moments, "card:ab-claude") || !slices.Contains(held.Moments, "illustration:ab") || slices.Contains(held.Moments, "cover:ab") {
		t.Fatal("gift changed the active appearance or published the cover", held, err)
	}
	for _, pick := range [][2]string{{"after-midnight", ""}, {"heart-moment", "card:ab-claude"}, {"heart-moment", "illustration:ab"}} {
		if _, err = service.Select(t.Context(), f.user, pick[0], pick[1]); !errors.Is(err, authz.ErrForbidden) {
			t.Fatal("restricted selection", pick, err)
		}
	}
	setArtworkPolicy(t, f, false)
	if _, err = service.Select(t.Context(), f.user, "after-midnight", ""); err != nil {
		t.Fatal(err)
	}
	setArtworkPolicy(t, f, true)
	if got, err := service.State(t.Context(), f.user); err != nil || got.Selected != "after-midnight" {
		t.Fatal("saved preference lost", got, err)
	}
	for _, id := range []string{"w", "ab"} {
		out, err := f.act(f.user, "claim-lunar-"+id, Action{Action: "claim", Theme: id})
		if err != nil || !slices.Contains(out.Snapshot.Claimed, id) {
			t.Fatal("single theme claim", id, err)
		}
	}
	state, err = f.s.State(t.Context(), f.user)
	if err != nil || state.Donation != "20" || state.Tickets["limited"] != 2 || state.Fragments[SSR] != 1 {
		t.Fatal("independent rewards", state.Donation, state.Tickets, state.Fragments, err)
	}
}
