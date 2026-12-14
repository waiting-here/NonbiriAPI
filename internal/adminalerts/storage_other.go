//go:build !windows && !linux && !darwin && !freebsd

package adminalerts

func volumeAvailableBytes(string) *uint64 { return nil }
