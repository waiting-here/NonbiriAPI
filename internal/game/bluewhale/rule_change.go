package bluewhale

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
)

const rulesChanged = "rules_changed"

func (r record) closedForRulesChange() bool {
	return r.ClosureReason == rulesChanged && (r.Status == "cancelled" || r.Status == "returned")
}

// CloseVoyageForRulesChangeTx closes a stopped ticket before activating new
// game rules. The caller owns the offline transaction. Standard clearance and
// any earned deep milestone were paid when their checkpoints were committed.
func CloseVoyageForRulesChangeTx(ctx context.Context, tx *sql.Tx, wallets finance.Solo, user int64, id string, now int64) error {
	r, err := loadSession(ctx, tx, id, user)
	if err != nil {
		return err
	}
	if r.Status != "playing" && r.Status != "sealed" {
		return ErrConflict
	}
	status := "cancelled"
	if r.Mode == "endless" {
		if !hasConfirmedDive(r) {
			return host.ErrInvariant
		}
		status = "returned"
	} else if r.Standard != nil || len(r.CheckpointHash) != 0 {
		return host.ErrInvariant
	}
	r.LastHash = nil
	r.ClosureReason = rulesChanged
	return finishVoyage(ctx, tx, wallets, &r, status, now)
}

// The offline close reads the last released checkpoint. Its version must
// remain independent of the format used to resume newly started voyages.
const releasedSnapshotVersion = 2

type releasedMilestone struct {
	Progress int `json:"progress"`
	Score    int `json:"score"`
	Ticks    int `json:"ticks"`
	Centis   int `json:"centis"`
}

// Resume keeps the last verified snapshot and its score and elapsed time.
// The first such snapshot is the completed standard voyage, even if the
// client has since dived offline without sealing another segment.
func hasConfirmedDive(r record) bool {
	var snapshot struct {
		Version int    `json:"version"`
		Mode    string `json:"mode"`
		Phase   string `json:"phase"`
		Score   *int   `json:"score"`
		Ticks   *int   `json:"ticks"`
		Voyage  struct {
			Seed      *uint32            `json:"seed"`
			Challenge *int               `json:"challenge"`
			Standard  *releasedMilestone `json:"standard"`
			Milestone *releasedMilestone `json:"milestone"`
		} `json:"voyage"`
	}
	if r.Standard == nil || r.Segment < 1 || len(r.CheckpointHash) != sha256.Size ||
		json.Unmarshal(r.SnapshotRaw, &snapshot) != nil || snapshot.Version != releasedSnapshotVersion ||
		snapshot.Voyage.Seed == nil || *snapshot.Voyage.Seed != r.Seed || snapshot.Voyage.Challenge == nil || *snapshot.Voyage.Challenge != r.Challenge ||
		snapshot.Score == nil || *snapshot.Score != r.Score || snapshot.Ticks == nil || *snapshot.Ticks < 0 || (*snapshot.Ticks)/60 != r.ElapsedSeconds || centis(*snapshot.Ticks) != r.ElapsedCentis {
		return false
	}
	standard := snapshot.Voyage.Standard
	if standard == nil || standard.Progress != 4 || standard.Score != r.Standard.Score || standard.Ticks < 0 || standard.Ticks > *snapshot.Ticks ||
		standard.Ticks/60 != r.Standard.ElapsedSeconds || standard.Centis != r.Standard.ElapsedCentis || standard.Centis != centis(standard.Ticks) {
		return false
	}
	if snapshot.Mode == "voyage" {
		return snapshot.Phase == "won" && r.Status == "playing" && standard.Ticks == *snapshot.Ticks && r.Mark == nil && snapshot.Voyage.Milestone == nil && !r.FirstClear && r.RewardPaid == 0
	}
	if snapshot.Mode != "endless" || snapshot.Phase != "pick" {
		return false
	}
	milestone := snapshot.Voyage.Milestone
	if milestone == nil {
		return r.Mark == nil && !r.FirstClear && r.RewardPaid == 0
	}
	return milestone.Progress >= 9 && milestone.Ticks >= standard.Ticks && milestone.Ticks <= *snapshot.Ticks &&
		r.Mark != nil && r.Mark.Mode == "endless" && r.Mark.Challenge == r.Challenge && r.Mark.Live &&
		r.Mark.Progress == milestone.Progress && r.Mark.Score == milestone.Score && r.Mark.Centis == milestone.Centis && milestone.Centis == centis(milestone.Ticks)
}
