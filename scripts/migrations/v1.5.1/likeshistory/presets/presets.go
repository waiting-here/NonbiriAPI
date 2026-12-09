// Package presets owns the four frozen Likes catalog releases used by the offline converter.
package presets

import (
	"embed"

	"github.com/waiting-here/NonbiriAPI/internal/game/likes/catalog"
)

//go:embed balance-v3/*.json prior-balance/*.json previous/*.json legacy/*.json
var files embed.FS

type Release uint8

const (
	BalanceV3 Release = iota
	PriorBalance
	Previous
	Legacy
)

var releases = [...]struct {
	directory, design, hashPrefix string
	turnSeconds                   int64
}{
	{"balance-v3", "0.19.0", "likes@3;ceil-speed-cost;image-shortage;hostile-harness-likes;self-overload\n", 30},
	{"prior-balance", "0.18.1", "likes@2;step-likes;role-passives;layer-resistance;stable-sota\n", 30},
	{"previous", "0.18.0", "likes@2;step-likes;role-passives;layer-resistance;stable-sota\n", 20},
	{"legacy", "0.17.0", "likes@1;positive-energy-overload;separate-round-start;manual-main-unless-stunned;overload-state\n", 20},
}

func (v Release) DesignVersion() string { return releases[v].design }
func (v Release) Load(mode string) (catalog.Config, string, error) {
	if int(v) >= len(releases) || (mode != "quick" && mode != "standard") {
		return catalog.Config{}, "", catalog.ErrCatalog
	}
	version := releases[v]
	body, err := files.ReadFile(version.directory + "/" + mode + ".json")
	if err != nil {
		return catalog.Config{}, "", err
	}
	return catalog.Decode(mode, body, version.hashPrefix, version.turnSeconds)
}

// Public returns the original public projection for the release and mode.
func (v Release) Public(mode string) (catalog.Snapshot, error) {
	c, hash, err := v.Load(mode)
	if err != nil {
		return catalog.Snapshot{}, err
	}
	return catalog.PublicSnapshot(c, hash, v.DesignVersion()), nil
}
