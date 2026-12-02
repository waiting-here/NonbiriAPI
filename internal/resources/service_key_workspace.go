package resources

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"net/http"
	"strconv"

	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

const (
	routeConnectionKeyMatrix   = "/api/connections/{id}/key-matrix"
	routeConnectionUnifiedKeys = "/api/connections/{id}/keys"
	routeCredentialPurge       = "/api/credentials/{id}/purge"
)

type ServiceCredentialMatrixRow struct {
	Credential
	Grants []EndpointKey `json:"grants"`
}

type ServiceKeyMatrix struct {
	Paged bool `json:"paged,omitempty"`
	*ServiceKeyGrid
}

type ServiceKeyGrid struct {
	Connection           Connection                   `json:"connection"`
	Endpoints            []Endpoint                   `json:"endpoints"`
	Credentials          []ServiceCredentialMatrixRow `json:"credentials"`
	OrphanedEndpointKeys []EndpointKey                `json:"orphaned_endpoint_keys"`
}

type CreateServiceKeyInput struct {
	Secret                []byte
	Note                  string
	EndpointIDs           []int64
	Enabled               bool
	OwnershipConfirmed    bool
	ForceStoreFalse       bool
	MaxConcurrency        int64
	MaxRPM                int64
	ConcurrencyOverflow   string
	RPMOverflow           string
	ConcurrencyQueueLimit int64
	RPMQueueLimit         int64
}

func (r *Repository) GetConnectionKeyMatrix(ctx context.Context, userID, connectionID int64) (ServiceKeyMatrix, error) {
	if r == nil || userID <= 0 || connectionID <= 0 {
		return ServiceKeyMatrix{}, ErrNotFound
	}
	return userPageRead(ctx, r, userID, pagination.Default(), func(ctx context.Context, tx *sql.Tx) (ServiceKeyMatrix, error) {
		if err := requireConnectionTx(ctx, tx, userID, connectionID); err != nil {
			return ServiceKeyMatrix{}, err
		}
		// Probe indexed IDs before computing counts or materializing the grid.
		var paged bool
		if err := tx.QueryRowContext(ctx, `SELECT CASE
WHEN EXISTS(SELECT 1 FROM endpoints WHERE connection_id=?1 LIMIT 1 OFFSET 16) THEN 1
WHEN EXISTS(SELECT 1 FROM credentials WHERE connection_id=?1 LIMIT 1 OFFSET 16) THEN 1
ELSE EXISTS(SELECT 1 FROM endpoints e CROSS JOIN endpoint_keys k ON k.endpoint_id=e.id
            WHERE e.connection_id=?1 LIMIT 1 OFFSET 128) END`, connectionID).Scan(&paged); err != nil {
			return ServiceKeyMatrix{}, err
		}
		if paged {
			return ServiceKeyMatrix{Paged: true}, nil
		}
		connection, err := getConnectionTx(ctx, tx, userID, connectionID)
		if err != nil {
			return ServiceKeyMatrix{}, err
		}

		epRows, err := tx.QueryContext(ctx, `
SELECT e.id,e.connector_type,e.base_url,e.note,e.enabled,e.revision,
       (SELECT count(*) FROM endpoint_keys k WHERE k.endpoint_id=e.id),
       e.created_at,e.updated_at,e.mainstream_channel_id,e.mainstream_channel_revision,
       e.mainstream_channel_name,e.mainstream_channel_category,
       e.connection_id,e.native_service_mask,e.rerank_format,e.rerank_path,COALESCE((SELECT name FROM service_connections WHERE id=e.connection_id),'')
FROM endpoints e
WHERE e.user_id=? AND e.connection_id=?
ORDER BY e.id ASC`, userID, connectionID)
		if err != nil {
			return ServiceKeyMatrix{}, fmt.Errorf("resources: list connection endpoints: %w", err)
		}
		endpoints := make([]Endpoint, 0)
		for epRows.Next() {
			item, scanErr := scanEndpoint(epRows)
			if scanErr != nil {
				epRows.Close()
				return ServiceKeyMatrix{}, scanErr
			}
			endpoints = append(endpoints, item)
		}
		if err := epRows.Err(); err != nil {
			epRows.Close()
			return ServiceKeyMatrix{}, err
		}
		if err := epRows.Close(); err != nil {
			return ServiceKeyMatrix{}, err
		}

		credRows, err := tx.QueryContext(ctx, credentialSelect+` AND cr.connection_id=? ORDER BY cr.id DESC`, userID, connectionID)
		if err != nil {
			return ServiceKeyMatrix{}, fmt.Errorf("resources: list connection credentials: %w", err)
		}
		credentials := make([]ServiceCredentialMatrixRow, 0)
		indexByCredID := make(map[string]int)
		for credRows.Next() {
			item, scanErr := scanCredential(credRows)
			if scanErr != nil {
				credRows.Close()
				return ServiceKeyMatrix{}, scanErr
			}
			indexByCredID[item.ID] = len(credentials)
			credentials = append(credentials, ServiceCredentialMatrixRow{
				Credential: item,
				Grants:     []EndpointKey{},
			})
		}
		if err := credRows.Err(); err != nil {
			credRows.Close()
			return ServiceKeyMatrix{}, err
		}
		if err := credRows.Close(); err != nil {
			return ServiceKeyMatrix{}, err
		}

		keyRows, err := tx.QueryContext(ctx, endpointKeySelect+` WHERE e.user_id=? AND e.connection_id=? ORDER BY k.endpoint_id ASC, k.id ASC`, userID, connectionID)
		if err != nil {
			return ServiceKeyMatrix{}, fmt.Errorf("resources: list connection endpoint keys: %w", err)
		}
		orphaned := make([]EndpointKey, 0)
		for keyRows.Next() {
			keyItem, scanErr := scanEndpointKey(keyRows)
			if scanErr != nil {
				keyRows.Close()
				return ServiceKeyMatrix{}, scanErr
			}
			if idx, ok := indexByCredID[keyItem.CredentialID]; ok {
				credentials[idx].Grants = append(credentials[idx].Grants, keyItem)
			} else {
				orphaned = append(orphaned, keyItem)
			}
		}
		if err := keyRows.Err(); err != nil {
			keyRows.Close()
			return ServiceKeyMatrix{}, err
		}
		if err := keyRows.Close(); err != nil {
			return ServiceKeyMatrix{}, err
		}

		return ServiceKeyMatrix{ServiceKeyGrid: &ServiceKeyGrid{
			Connection:           connection,
			Endpoints:            endpoints,
			Credentials:          credentials,
			OrphanedEndpointKeys: orphaned,
		}}, nil
	})
}

func validCreateServiceKeyInput(input CreateServiceKeyInput) bool {
	if !input.OwnershipConfirmed || !validateEndpointSecretPlaintext(input.Secret) || !validateNote(input.Note) {
		return false
	}
	if !validKeyLimit(input.MaxConcurrency) || !validKeyLimit(input.MaxRPM) ||
		!validKeyOverflow(keyOverflowDefault(input.ConcurrencyOverflow)) ||
		!validKeyOverflow(keyOverflowDefault(input.RPMOverflow)) ||
		!validKeyLimit(input.ConcurrencyQueueLimit) || !validKeyLimit(input.RPMQueueLimit) {
		return false
	}
	if len(input.EndpointIDs) > 128 {
		return false
	}
	seen := make(map[int64]struct{}, len(input.EndpointIDs))
	for _, id := range input.EndpointIDs {
		if id <= 0 {
			return false
		}
		if _, dup := seen[id]; dup {
			return false
		}
		seen[id] = struct{}{}
	}
	return true
}

func (r *Repository) CreateServiceKey(ctx context.Context, userID, connectionID int64, mutation ControlMutation, input CreateServiceKeyInput) (MutationResult[ServiceCredentialMatrixRow], error) {
	if r == nil || userID <= 0 || connectionID <= 0 || !validResourceMutation(mutation, http.MethodPost, routeConnectionUnifiedKeys, connectionID) || !validCreateServiceKeyInput(input) {
		return MutationResult[ServiceCredentialMatrixRow]{}, ErrInvalidRequest
	}
	writer, ok := r.secrets.(SharedSecretWriter)
	if !ok || isNilInterface(writer) {
		return MutationResult[ServiceCredentialMatrixRow]{}, ErrUnavailable
	}
	plaintext := append([]byte(nil), input.Secret...)
	defer clear(plaintext)

	return ownerResourceMutation(ctx, r, userID, mutation, http.StatusCreated, "credential", func(ctx context.Context, tx *sql.Tx, now int64) (ServiceCredentialMatrixRow, ResourceOperationResult, error) {
		if err := requireConnectionTx(ctx, tx, userID, connectionID); err != nil {
			return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
		}
		targetIDs := append([]int64(nil), input.EndpointIDs...)
		if len(targetIDs) == 0 {
			existing, err := resourceIDsTx(ctx, tx, `SELECT id FROM endpoints WHERE user_id=? AND connection_id=? ORDER BY id ASC LIMIT 2`, userID, connectionID)
			if err != nil {
				return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
			}
			if len(existing) == 1 {
				targetIDs = existing
			}
		}
		connectionRef := strconv.FormatInt(connectionID, 10)
		endpoints := make([]Endpoint, 0, len(targetIDs))
		for _, endpointID := range targetIDs {
			ep, err := getEndpointTx(ctx, tx, userID, endpointID)
			if err != nil {
				return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
			}
			if ep.ConnectionID == nil || *ep.ConnectionID != connectionRef {
				return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, ErrNotFound
			}
			endpoints = append(endpoints, ep)
		}

		stored, err := writer.WriteCredentialSecret(ctx, tx, plaintext, now)
		if err != nil {
			return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
		}
		credID, _, err := createCredentialFromSecretTx(ctx, tx, userID, connectionID, input.Note, stored, now)
		if err != nil {
			return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
		}

		grants := make([]EndpointKey, 0, len(targetIDs))
		for i, endpointID := range targetIDs {
			ep := endpoints[i]
			epServices := append([]connectorcontract.NativeService(nil), ep.NativeServices...)
			forceStore := input.ForceStoreFalse && connectorcontract.Type(ep.ConnectorType).NativeChatCompletions()
			grant, err := r.CreateEndpointKeyInTransaction(ctx, tx, userID, endpointID, CreateEndpointKeyInput{
				CredentialID:          credID,
				NativeServices:        &epServices,
				Note:                  input.Note,
				Enabled:               input.Enabled,
				OwnershipConfirmed:    true,
				ForceStoreFalse:       forceStore,
				MaxConcurrency:        input.MaxConcurrency,
				MaxRPM:                input.MaxRPM,
				ConcurrencyOverflow:   input.ConcurrencyOverflow,
				RPMOverflow:           input.RPMOverflow,
				ConcurrencyQueueLimit: input.ConcurrencyQueueLimit,
				RPMQueueLimit:         input.RPMQueueLimit,
			})
			if err != nil {
				return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
			}
			grants = append(grants, grant)
		}

		cred, err := getCredentialTx(ctx, tx, userID, credID)
		if err != nil {
			return ServiceCredentialMatrixRow{}, ResourceOperationResult{}, err
		}
		receipt := ResourceOperationResult{
			ConnectionID:      strconv.FormatInt(connectionID, 10),
			CredentialID:      cred.ID,
			CredentialVersion: cred.CredentialVersion,
		}
		if len(grants) == 1 {
			receipt.EndpointID = grants[0].EndpointID
			receipt.EndpointKeyID = grants[0].ID
		}
		return ServiceCredentialMatrixRow{Credential: cred, Grants: grants}, receipt, nil
	})
}

func (r *Repository) PurgeCredential(ctx context.Context, userID, credentialID int64, mutation ControlMutation, expectedRevision int64) (MutationResult[struct{}], error) {
	if r == nil || userID <= 0 || credentialID <= 0 || expectedRevision <= 0 || !validResourceMutation(mutation, http.MethodPost, routeCredentialPurge, credentialID) {
		return MutationResult[struct{}]{}, ErrInvalidRequest
	}
	return ownerResourceMutation(ctx, r, userID, mutation, http.StatusNoContent, "", func(ctx context.Context, tx *sql.Tx, now int64) (struct{}, ResourceOperationResult, error) {
		return struct{}{}, ResourceOperationResult{}, r.purgeCredentialInTransaction(ctx, tx, userID, credentialID, expectedRevision, now)
	})
}

func (r *Repository) purgeCredentialInTransaction(ctx context.Context, tx *sql.Tx, userID, credentialID, expectedRevision, now int64) error {
	item, err := getCredentialTx(ctx, tx, userID, credentialID)
	if err != nil {
		return err
	}
	if item.Revision != strconv.FormatInt(expectedRevision, 10) || expectedRevision == math.MaxInt64 {
		return ErrConflict
	}
	locked, err := credentialLockedTx(ctx, tx, userID, credentialID)
	if err != nil {
		return err
	}
	if locked {
		return ErrResourceLocked
	}

	type attachedKey struct {
		keyID      int64
		endpointID int64
		secretRef  sql.NullInt64
	}
	rows, err := tx.QueryContext(ctx, `
SELECT k.id, k.endpoint_id, kc.secret_ref_id
FROM endpoint_keys k
JOIN endpoint_key_grant_revisions g ON g.id=k.current_grant_revision_id
JOIN endpoints e ON e.id=k.endpoint_id
LEFT JOIN endpoint_key_current_credentials kc ON kc.id=k.id AND kc.endpoint_id=k.endpoint_id
WHERE e.user_id=? AND g.owner_user_id=? AND g.credential_id=?
ORDER BY k.id ASC`, userID, userID, credentialID)
	if err != nil {
		return err
	}
	var attached []attachedKey
	var keyIDs []int64
	for rows.Next() {
		var ak attachedKey
		if scanErr := rows.Scan(&ak.keyID, &ak.endpointID, &ak.secretRef); scanErr != nil {
			rows.Close()
			return scanErr
		}
		attached = append(attached, ak)
		keyIDs = append(keyIDs, ak.keyID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	for _, ak := range attached {
		keyLocked, err := endpointKeyLockedTx(ctx, tx, ak.keyID)
		if err != nil {
			return err
		}
		if keyLocked {
			return ErrResourceLocked
		}
	}

	if len(keyIDs) > 0 {
		models, err := bindingRevisionTargetsForKeysTx(ctx, tx, userID, keyIDs)
		if err != nil {
			return err
		}
		if err := validateBindingRevisionTargets(models); err != nil {
			return err
		}
		if err := r.projection.PrepareEndpointKeyDeletion(ctx, tx, userID, keyIDs, now); err != nil {
			return fmt.Errorf("resources: prepare purged key projection deletion: %w", err)
		}
		if err := r.keyDeletion.PrepareEndpointKeyDeletion(ctx, tx, userID, keyIDs, now); err != nil {
			return fmt.Errorf("resources: prepare purged key deletion: %w", err)
		}
		if err := advanceBindingRevisionsForDeletionTx(ctx, tx, userID, models, now); err != nil {
			return err
		}
		for _, ak := range attached {
			res, err := tx.ExecContext(ctx, `DELETE FROM endpoint_keys WHERE id=? AND endpoint_id=?`, ak.keyID, ak.endpointID)
			if err != nil {
				return fmt.Errorf("resources: delete purged endpoint key: %w", err)
			}
			if deleted, _ := res.RowsAffected(); deleted != 1 {
				return ErrConflict
			}
			if ak.secretRef.Valid {
				if err := r.secrets.MarkEndpointSecretOrphaned(ctx, tx, ak.secretRef.Int64, now); err != nil {
					return fmt.Errorf("resources: orphan purged endpoint secret: %w", err)
				}
			}
		}
		if err := r.reconcileRoutingTargetsTx(ctx, tx, userID, models); err != nil {
			return err
		}
	}

	sourceIDs, err := resourceIDsTx(ctx, tx, `SELECT s.id FROM discovery_sources s JOIN discovery_source_revisions sr ON sr.id=s.current_revision_id WHERE s.user_id=? AND sr.credential_id=? ORDER BY s.id ASC`, userID, credentialID)
	if err != nil {
		return err
	}
	for _, sourceID := range sourceIDs {
		if err := r.deleteSourceInTransaction(ctx, tx, userID, sourceID, now); err != nil {
			return err
		}
	}

	return r.deleteCredentialInTransaction(ctx, tx, userID, credentialID, expectedRevision, now)
}

func (api *httpAPI) getConnectionKeyMatrix(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireNoBody(writer, request) || !requireEmptyQuery(writer, request) {
		return
	}
	matrix, err := api.repository.GetConnectionKeyMatrix(request.Context(), principal.UserID, id)
	if err != nil {
		writeResourceError(writer, err)
		return
	}
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, http.StatusOK, matrix)
}

func (api *httpAPI) createConnectionUnifiedKey(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var body struct {
		Secret                requestField[string]   `json:"secret"`
		Note                  requestField[string]   `json:"note"`
		EndpointIDs           requestField[[]string] `json:"endpoint_ids"`
		Enabled               requestField[bool]     `json:"enabled"`
		OwnershipConfirmed    requestField[bool]     `json:"ownership_confirmed"`
		ForceStoreFalse       requestField[bool]     `json:"force_store_false"`
		MaxConcurrency        requestField[int64]    `json:"max_concurrency"`
		MaxRPM                requestField[int64]    `json:"max_rpm"`
		ConcurrencyOverflow   requestField[string]   `json:"concurrency_overflow"`
		RPMOverflow           requestField[string]   `json:"rpm_overflow"`
		ConcurrencyQueueLimit requestField[int64]    `json:"concurrency_queue_limit"`
		RPMQueueLimit         requestField[int64]    `json:"rpm_queue_limit"`
	}
	if _, ok := decodeStrictObject(writer, request, &body); !ok {
		return
	}
	if !body.Secret.Set || !body.OwnershipConfirmed.Set || !body.OwnershipConfirmed.Value {
		writeResourceError(writer, ErrInvalidRequest)
		return
	}
	parsedIDs := make([]int64, 0, len(body.EndpointIDs.Value))
	canonicalEndpointIDs := make([]string, 0, len(body.EndpointIDs.Value))
	for _, rawID := range body.EndpointIDs.Value {
		epID, err := parseDecimalID(rawID)
		if err != nil {
			writeResourceError(writer, ErrInvalidRequest)
			return
		}
		parsedIDs = append(parsedIDs, epID)
		canonicalEndpointIDs = append(canonicalEndpointIDs, strconv.FormatInt(epID, 10))
	}
	enabled := true
	if body.Enabled.Set {
		enabled = body.Enabled.Value
	}
	canonical := struct {
		Secret                string   `json:"secret"`
		Note                  string   `json:"note"`
		EndpointIDs           []string `json:"endpoint_ids,omitempty"`
		Enabled               bool     `json:"enabled"`
		OwnershipConfirmed    bool     `json:"ownership_confirmed"`
		ForceStoreFalse       bool     `json:"force_store_false"`
		MaxConcurrency        int64    `json:"max_concurrency"`
		MaxRPM                int64    `json:"max_rpm"`
		ConcurrencyOverflow   string   `json:"concurrency_overflow,omitempty"`
		RPMOverflow           string   `json:"rpm_overflow,omitempty"`
		ConcurrencyQueueLimit int64    `json:"concurrency_queue_limit"`
		RPMQueueLimit         int64    `json:"rpm_queue_limit"`
	}{
		Secret:                body.Secret.Value,
		Note:                  body.Note.Value,
		EndpointIDs:           canonicalEndpointIDs,
		Enabled:               enabled,
		OwnershipConfirmed:    true,
		ForceStoreFalse:       body.ForceStoreFalse.Value,
		MaxConcurrency:        body.MaxConcurrency.Value,
		MaxRPM:                body.MaxRPM.Value,
		ConcurrencyOverflow:   body.ConcurrencyOverflow.Value,
		RPMOverflow:           body.RPMOverflow.Value,
		ConcurrencyQueueLimit: body.ConcurrencyQueueLimit.Value,
		RPMQueueLimit:         body.RPMQueueLimit.Value,
	}
	mutation, ok := controlMutation(writer, request, routeConnectionUnifiedKeys, []int64{id}, canonical)
	if !ok {
		return
	}
	plaintext := []byte(body.Secret.Value)
	body.Secret.Value, canonical.Secret = "", ""
	defer clear(plaintext)
	defer clear(mutation.CanonicalBody)

	result, err := api.repository.CreateServiceKey(request.Context(), principal.UserID, id, mutation, CreateServiceKeyInput{
		Secret:                plaintext,
		Note:                  canonical.Note,
		EndpointIDs:           parsedIDs,
		Enabled:               enabled,
		OwnershipConfirmed:    true,
		ForceStoreFalse:       canonical.ForceStoreFalse,
		MaxConcurrency:        canonical.MaxConcurrency,
		MaxRPM:                canonical.MaxRPM,
		ConcurrencyOverflow:   canonical.ConcurrencyOverflow,
		RPMOverflow:           canonical.RPMOverflow,
		ConcurrencyQueueLimit: canonical.ConcurrencyQueueLimit,
		RPMQueueLimit:         canonical.RPMQueueLimit,
	})
	if err != nil {
		writeResourceError(writer, err)
		return
	}
	writeMutation(writer, result)
}

func (api *httpAPI) purgeCredential(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var body struct {
		ExpectedRevision requestField[string] `json:"expected_revision"`
	}
	if _, ok := decodeStrictObject(writer, request, &body); !ok {
		return
	}
	revision, ok := canonicalExpectedRevision(body.ExpectedRevision)
	if !ok {
		writeResourceError(writer, ErrInvalidRequest)
		return
	}
	canonical := struct {
		ExpectedRevision string `json:"expected_revision"`
	}{body.ExpectedRevision.Value}
	mutation, ok := controlMutation(writer, request, routeCredentialPurge, []int64{id}, canonical)
	if !ok {
		return
	}
	result, err := api.repository.PurgeCredential(request.Context(), principal.UserID, id, mutation, revision)
	if err != nil {
		writeResourceError(writer, err)
		return
	}
	writeMutation(writer, result)
}
