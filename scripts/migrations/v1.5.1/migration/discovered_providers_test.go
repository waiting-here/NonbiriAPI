package migration

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

func TestDiscoveredProviderRebuildPreservesCatalogIdentity(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "catalog.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mustExec(t, db, `CREATE TABLE model_catalog_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,source_type TEXT,provider TEXT NOT NULL CHECK(typeof(provider)='text' AND length(provider) BETWEEN 0 AND 128));
 CREATE VIEW charity_model_catalog AS SELECT * FROM model_catalog_entries;
 CREATE VIEW endpoint_key_catalog_entries AS SELECT * FROM model_catalog_entries;
 CREATE UNIQUE INDEX catalog_provider ON model_catalog_entries(provider);
 CREATE TABLE captures(id INTEGER);
 CREATE TRIGGER catalog_capture AFTER INSERT ON model_catalog_entries BEGIN INSERT INTO captures VALUES(NEW.id); END;
 INSERT INTO model_catalog_entries VALUES(40,'automatic','one'),(41,'manual','two'),(80,'manual','removed');
 DELETE FROM model_catalog_entries WHERE id=80;`)
	for _, commit := range []bool{false, true} {
		tx, err := db.BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := migrateDiscoveredProviders(t.Context(), tx); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if commit {
			err = tx.Commit()
		} else {
			err = tx.Rollback()
		}
		if err != nil {
			t.Fatal(err)
		}
		var ok bool
		if err := db.QueryRow(`SELECT (SELECT group_concat(provider,',' ORDER BY id) FROM endpoint_key_catalog_entries)='one,two'
  AND (SELECT sum(id) FROM charity_model_catalog)=81
  AND (SELECT seq FROM sqlite_sequence WHERE name='model_catalog_entries')=80
  AND (SELECT count(*) FROM captures)=3`).Scan(&ok); err != nil || !ok {
			t.Fatalf("catalog rebuild lost rows, identity or capture state: %v", err)
		}
		long := strings.Repeat("供", 129)
		_, err = db.Exec("INSERT INTO model_catalog_entries(source_type,provider) VALUES('automatic',?)", long)
		if (err == nil) != commit {
			t.Fatalf("automatic label accepted after commit=%t: %v", commit, err)
		}
		if _, err = db.Exec("INSERT INTO model_catalog_entries(source_type,provider) VALUES('manual',?)", long+"m"); err == nil {
			t.Fatal("long manual provider accepted")
		}
	}
	var last int
	if err := db.QueryRow("SELECT max(id) FROM captures").Scan(&last); err != nil || last != 81 {
		t.Fatalf("new identity/capture=%d: %v", last, err)
	}
}
