package gacha

import (
	"context"
	"database/sql"
	"slices"
)

// AppearanceOptionsTx reads ownership and past openings once for both the
// moment picker and SP appearances. Ratings limit display, never ownership.
func (s *Service) AppearanceOptionsTx(ctx context.Context, tx *sql.Tx, user int64) ([]string, map[string]bool, error) {
	owned := map[string]bool{}
	rows, err := tx.QueryContext(ctx, "SELECT card_id FROM gacha_owned WHERE user_id=?", user)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, nil, err
		}
		owned[id] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, nil, err
	}
	options := []string{"cover:permanent"}
	at, err := s.now()
	if err != nil {
		return nil, nil, err
	}
	offered, err := readOfferedArtwork(ctx, tx, at)
	if err != nil {
		return nil, nil, err
	}
	for _, cover := range poolCoverIDs() {
		if cover != "permanent" && offered["cover:"+cover] {
			options = append(options, "cover:"+cover)
		}
	}
	incomplete := make(map[string]bool, len(catalog.Themes))
	for _, card := range catalog.Cards {
		if card.Source != "limited" {
			offered["card:"+card.ID] = true
		}
		if owned[card.ID] {
			options = append(options, "card:"+card.ID)
		} else {
			incomplete[card.Theme] = true
		}
	}
	for _, theme := range catalog.Themes {
		if !incomplete[theme.ID] {
			options = append(options, "illustration:"+theme.ID)
		}
	}
	// Keep the default first and the rest deterministic across configuration revisions.
	slices.Sort(options[1:])
	return options, offered, nil
}
