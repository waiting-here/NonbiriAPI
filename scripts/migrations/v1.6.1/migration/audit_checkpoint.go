package migration

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

type auditEntry struct {
	ElapsedMS      int64    `json:"elapsed_ms"`
	GatewayChanges []string `json:"gateway_changes,omitempty"`
}

type auditReceipt struct {
	Identity  string                `json:"identity"`
	AsOf      int64                 `json:"as_of"`
	Completed map[string]auditEntry `json:"completed"`
}

type signedAudit struct {
	Receipt auditReceipt `json:"receipt"`
	MAC     string       `json:"mac"`
}

type auditFile struct {
	path string
	info os.FileInfo
	wal  bool
}

type auditCheckpoint struct {
	path, config, seal string
	key                []byte
	files              []auditFile
	receipt            auditReceipt
}

const changedAudit = operatorMessage("offline audit: source or supporting files changed; use a fresh matching recovery copy")
const invalidReceipt = operatorMessage("offline audit: checkpoint is damaged or belongs to different inputs; use a fresh matching recovery copy")
const receiptIO = operatorMessage("offline audit: could not read or save the checkpoint in the private audit directory")

func (c *auditCheckpoint) close() { clear(c.key) }

// SQLite may create an empty WAL and rebuild the SHM index to coordinate
// readers. Only the main file and a nonempty WAL contribute database pages.
func (f auditFile) unchanged() bool {
	info, err := os.Stat(f.path)
	if f.wal && (f.info == nil || f.info.Size() == 0) {
		return errors.Is(err, os.ErrNotExist) || err == nil && info.Mode().IsRegular() && info.Size() == 0
	}
	if f.info == nil {
		return errors.Is(err, os.ErrNotExist)
	}
	return err == nil && os.SameFile(f.info, info) && f.info.Size() == info.Size() && f.info.ModTime().Equal(info.ModTime())
}

func (c *auditCheckpoint) unchanged() error {
	for _, f := range c.files {
		if !f.unchanged() {
			return changedAudit
		}
	}
	return nil
}

func hashAuditFile(ctx context.Context, path string, wal bool) ([sha256.Size]byte, auditFile, error) {
	stamp := auditFile{path: path, wal: wal}
	var digest [sha256.Size]byte
	info, err := os.Stat(path)
	if wal && errors.Is(err, os.ErrNotExist) {
		return sha256.Sum256(nil), stamp, nil
	}
	if err != nil {
		return digest, stamp, err
	}
	if !info.Mode().IsRegular() {
		return digest, stamp, changedAudit
	}
	f, err := os.Open(path)
	if err != nil {
		return digest, stamp, err
	}
	defer f.Close()
	stamp.info, err = f.Stat()
	if err != nil || !os.SameFile(stamp.info, info) {
		return digest, stamp, changedAudit
	}
	h := sha256.New()
	buf := make([]byte, 256*1024)
	for {
		if err := ctx.Err(); err != nil {
			return digest, stamp, err
		}
		n, err := f.Read(buf)
		h.Write(buf[:n])
		if err == io.EOF {
			break
		}
		if err != nil {
			return digest, stamp, err
		}
	}
	copy(digest[:], h.Sum(nil))
	if !stamp.unchanged() {
		return digest, stamp, changedAudit
	}
	return digest, stamp, nil
}

func (c *auditCheckpoint) prepare(ctx context.Context, database string, vault *secret.Vault) error {
	var err error
	c.key, err = vault.DeriveGenerationTwoSubkey([]byte("offline/v1.6.1/source-audit/checkpoint/v1"))
	if err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		executable = "/proc/self/exe"
	}
	identity := hmac.New(sha256.New, c.key)
	identity.Write([]byte("source-identity/v1\x00"))
	for _, input := range []auditFile{{path: database}, {path: database + "-wal", wal: true}, {path: c.config}, {path: c.seal}, {path: executable}} {
		digest, stamp, err := hashAuditFile(ctx, input.path, input.wal)
		if err != nil {
			return err
		}
		identity.Write(digest[:])
		c.files = append(c.files, stamp)
	}
	// The preflight rejects a rollback journal; also detect one appearing later.
	c.files = append(c.files, auditFile{path: database + "-journal"})
	id := hex.EncodeToString(identity.Sum(nil))
	info, err := os.Lstat(c.path)
	if errors.Is(err, os.ErrNotExist) {
		c.receipt = auditReceipt{Identity: id, AsOf: time.Now().Unix(), Completed: make(map[string]auditEntry)}
		return c.unchanged()
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1024*1024 {
		return invalidReceipt
	}
	data, err := os.ReadFile(c.path)
	if err != nil {
		return receiptIO
	}
	var signed signedAudit
	if json.Unmarshal(data, &signed) != nil || signed.Receipt.Completed == nil || signed.Receipt.Identity != id {
		return invalidReceipt
	}
	expected, err := c.sign(signed.Receipt)
	if err != nil || !hmac.Equal([]byte(signed.MAC), []byte(expected)) {
		return invalidReceipt
	}
	c.receipt = signed.Receipt
	return c.unchanged()
}

func (c *auditCheckpoint) sign(receipt auditReceipt) (string, error) {
	b, err := json.Marshal(receipt)
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, c.key)
	mac.Write([]byte("completed-checks/v1\x00"))
	mac.Write(b)
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func (c *auditCheckpoint) save() error {
	mac, err := c.sign(c.receipt)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(c.path), ".v161-audit-*")
	if err != nil {
		return receiptIO
	}
	defer os.Remove(tmp.Name())
	writeErr := json.NewEncoder(tmp).Encode(signedAudit{Receipt: c.receipt, MAC: mac})
	if writeErr == nil {
		writeErr = tmp.Sync()
	}
	if err := tmp.Close(); err != nil || writeErr != nil {
		return receiptIO
	}
	if err := replaceAuditFile(tmp.Name(), c.path); err != nil {
		return receiptIO
	}
	return nil
}

// Only an authenticated and durably published scan emits "completed".
func (c *auditCheckpoint) step(ctx context.Context, phase, id, table, topic string, changes *[]string, work func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if c != nil {
		if err := c.unchanged(); err != nil {
			return err
		}
		if saved, ok := c.receipt.Completed[id]; ok {
			if changes != nil {
				*changes = append(*changes, saved.GatewayChanges...)
			}
			reportReused(ctx, phase, table, id)
			return nil
		}
	}
	err := namedProgressStep(ctx, phase, 0, table, id, func() error {
		started := time.Now()
		if err := work(); err != nil {
			return err
		}
		if c == nil {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := c.unchanged(); err != nil {
			return err
		}
		entry := auditEntry{ElapsedMS: time.Since(started).Milliseconds()}
		if changes != nil {
			entry.GatewayChanges = *changes
		}
		c.receipt.Completed[id] = entry
		return c.save()
	})
	return operationFailure(ctx, topic, err)
}
