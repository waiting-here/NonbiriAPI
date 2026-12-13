package adminalerts

import (
	"context"
	"database/sql"
	"errors"
	"os"
)

// StorageStatus distinguishes reusable pages inside SQLite from space
// available on the volume. PageBytes includes both used and free pages.
// File sizes are sampled just after the read transaction and can differ
// from the snapshot while commits are still in the WAL.
type StorageStatus struct {
	PageBytes            int64   `json:"page_bytes"`
	ReusableBytes        int64   `json:"reusable_bytes"`
	MainFileBytes        *int64  `json:"main_file_bytes,omitempty"`
	WALFileBytes         *int64  `json:"wal_file_bytes,omitempty"`
	VolumeAvailableBytes *uint64 `json:"volume_available_bytes,omitempty"`
}

// Read the pager metadata, not the contents or layout of individual tables.
// Keep the local filename out of the response and out of diagnostic errors.
func storagePages(ctx context.Context, tx *sql.Tx) (*StorageStatus, string) {
	var answer StorageStatus
	var main string
	err := tx.QueryRowContext(ctx, `SELECT file,page_size*page_count,page_size*freelist_count
    FROM pragma_database_list,pragma_page_size,pragma_page_count,pragma_freelist_count
    WHERE name='main'`).Scan(&main, &answer.PageBytes, &answer.ReusableBytes)
	if err != nil {
		return nil, ""
	}
	return &answer, main
}

func (s *StorageStatus) sampleFiles(main string) {
	if info, err := os.Stat(main); err == nil {
		size := info.Size()
		s.MainFileBytes = &size
	}
	if info, err := os.Stat(main + "-wal"); err == nil {
		size := info.Size()
		s.WALFileBytes = &size
	} else if errors.Is(err, os.ErrNotExist) {
		s.WALFileBytes = new(int64)
	}
	s.VolumeAvailableBytes = volumeAvailableBytes(main)
}
