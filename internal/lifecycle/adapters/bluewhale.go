package adapters

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

type BlueWhaleAdapter struct{ service *host.Service }

func NewRegisteredBlueWhale(s *host.Service) *BlueWhaleAdapter { return &BlueWhaleAdapter{s} }
func (a *BlueWhaleAdapter) ExportBlueWhale(ctx context.Context, tx *sql.Tx, r lifecycle.ExportRequest) (lifecycle.BlueWhaleExport, lifecycle.ExportFinalizer, error) {
	v, end, err := exportRegisteredGame[bluewhale.Export](a.service, game.BlueWhaleID, ctx, tx, r)
	out := lifecycle.BlueWhaleExport{ExpressFirstCleared: v.ExpressFirstCleared, VoyageFirstCleared: v.VoyageFirstCleared, Bests: []json.RawMessage{}, Sessions: []json.RawMessage{}}
	if err != nil {
		return out, end, err
	}
	for _, s := range v.Sessions {
		body, err := json.Marshal(s)
		if err != nil {
			return out, end, err
		}
		out.Sessions = append(out.Sessions, body)
	}
	for _, best := range v.Bests {
		body, err := json.Marshal(best)
		if err != nil {
			return out, end, err
		}
		out.Bests = append(out.Bests, body)
	}
	return out, end, nil
}
func (a *BlueWhaleAdapter) PrepareDelete(ctx context.Context, tx *sql.Tx, r lifecycle.DeleteRequest) (lifecycle.DeleteFinalizer, error) {
	return deleteRegisteredGame(a.service, game.BlueWhaleID, ctx, tx, r)
}
func (a *BlueWhaleAdapter) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	return retainRegisteredGame(a.service, game.BlueWhaleID, ctx, now, limit, deadline)
}
