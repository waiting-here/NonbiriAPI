package adminalerts

import (
	"path/filepath"

	"golang.org/x/sys/windows"
)

func volumeAvailableBytes(file string) *uint64 {
	dir, err := windows.UTF16PtrFromString(filepath.Dir(file))
	if err != nil {
		return nil
	}
	var available uint64
	if windows.GetDiskFreeSpaceEx(dir, &available, nil, nil) != nil {
		return nil
	}
	return &available
}
