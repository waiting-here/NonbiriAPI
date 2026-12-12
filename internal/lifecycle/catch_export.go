package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
)

// Each session includes its versioned checkpoint and replayable control batches.
type CatchExport struct {
	FirstCleared bool              `json:"first_cleared"`
	Sessions     []json.RawMessage `json:"sessions"`
}
type CatchExporter interface {
	ExportCatch(context.Context, *sql.Tx, ExportRequest) (CatchExport, ExportFinalizer, error)
}

type BlueWhaleProgress struct {
	Clears        map[string][]int `json:"clears"`
	Badges        []string         `json:"badges"`
	ClaimedBadges []string         `json:"claimed_badges"`
}
type BlueWhaleExport struct {
	Progress            BlueWhaleProgress `json:"progress"`
	ExpressFirstCleared bool              `json:"express_first_cleared"`
	VoyageFirstCleared  bool              `json:"voyage_first_cleared"`
	Sessions            []json.RawMessage `json:"sessions"`
	Bests               []json.RawMessage `json:"bests"`
}
type BlueWhaleExporter interface {
	ExportBlueWhale(context.Context, *sql.Tx, ExportRequest) (BlueWhaleExport, ExportFinalizer, error)
}
