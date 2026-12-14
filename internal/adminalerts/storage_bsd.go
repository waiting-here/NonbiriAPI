//go:build darwin || freebsd

package adminalerts

import "golang.org/x/sys/unix"

func volumeAvailableBytes(file string) *uint64 {
	var stat unix.Statfs_t
	if unix.Statfs(file, &stat) != nil || stat.Bsize <= 0 {
		return nil
	}
	// Exclude blocks reserved for the system administrator.
	var available uint64
	if stat.Bavail > 0 {
		available = uint64(stat.Bavail) * uint64(stat.Bsize)
	}
	return &available
}
