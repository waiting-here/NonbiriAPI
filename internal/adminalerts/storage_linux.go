package adminalerts

import "golang.org/x/sys/unix"

func volumeAvailableBytes(file string) *uint64 {
	var stat unix.Statfs_t
	if unix.Statfs(file, &stat) != nil {
		return nil
	}
	unit := int64(stat.Frsize)
	if unit <= 0 {
		unit = int64(stat.Bsize)
	}
	if unit <= 0 {
		return nil
	}
	// The service cannot budget reserved blocks, even when run as root.
	available := uint64(stat.Bavail) * uint64(unit)
	return &available
}
