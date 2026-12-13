package adminalerts

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

func TestStorageReadoutSeparatesReusablePagesAndDiskSpace(t *testing.T) {
	e := newAlertTestEnvironment(t)
	db := e.store.DB()
	// Reclaim pages without shrinking the file. Keep a live WAL as well.
	if _, err := db.Exec(`CREATE TABLE storage_sample(data BLOB);
        INSERT INTO storage_sample VALUES(zeroblob(1048576));
        DROP TABLE storage_sample;`); err != nil {
		t.Fatal(err)
	}
	var main, name string
	var seq int
	if err := db.QueryRow("PRAGMA database_list").Scan(&seq, &name, &main); err != nil || name != "main" || main == "" {
		t.Fatal("missing main database", err)
	}
	fileSize := func(path string) int64 {
		t.Helper()
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return info.Size()
	}
	read := func(q string) int64 {
		t.Helper()
		var n int64
		if err := db.QueryRow(q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	unit, all, free := read("PRAGMA page_size"), read("PRAGMA page_count"), read("PRAGMA freelist_count")
	handler := e.handler(t, http.MethodGet, routeAlerts)
	resp := invokeAlertHandler(t, handler, http.MethodGet, routeAlerts+"?page=1&resolved=false", nil, "", e.adminID, nil)
	if strings.Contains(resp.Body.String(), filepath.Base(main)) {
		t.Fatal("disclosed database path")
	}
	page := decodeAlertPage(t, resp)
	if page.Maintenance == nil || page.Maintenance.Storage == nil {
		t.Fatal("missing storage summary")
	}
	state := page.Maintenance.Storage
	if state.PageBytes != all*unit || state.ReusableBytes != free*unit || state.ReusableBytes == 0 {
		t.Fatalf("wrong page counts: %+v; expected %d free of %d", state, free, all)
	}
	if state.MainFileBytes == nil || *state.MainFileBytes != fileSize(main) || state.WALFileBytes == nil || *state.WALFileBytes != fileSize(main+"-wal") {
		t.Fatal("file sizes do not match the main file and WAL")
	}
	if (runtime.GOOS == "linux" || runtime.GOOS == "windows") && state.VolumeAvailableBytes == nil {
		t.Fatal("missing volume availability")
	}
	page = decodeAlertPage(t, invokeAlertHandler(t, handler, http.MethodGet, routeAlerts, nil, "", e.adminID, nil))
	if page.Maintenance != nil {
		t.Fatal("cursor API received storage data")
	}
	e.authorizer.forced = authz.ErrForbidden
	resp = invokeAlertHandler(t, handler, http.MethodGet, routeAlerts+"?page=1", nil, "", e.adminID, nil)
	requireErrorCode(t, resp, http.StatusForbidden, httperr.CodeForbidden)
	if strings.Contains(resp.Body.String(), "page_bytes") {
		t.Fatal("disclosed storage to a revoked session")
	}
}
