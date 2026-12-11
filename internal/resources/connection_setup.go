package resources

import (
	"context"
	"database/sql"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
)

const routeConnectionSetup = "/api/connections/setup"

type connectionSetupResult struct {
	Endpoint Endpoint    `json:"endpoint"`
	Key      EndpointKey `json:"key"`
}

func (api *httpAPI) setupConnection(w http.ResponseWriter, req *http.Request, p UserPrincipal) {
	if !requireEmptyQuery(w, req) {
		return
	}
	var body struct {
		Name            requestField[string]                             `json:"name"`
		Endpoint        createEndpointRequest                            `json:"endpoint"`
		Key             createEndpointKeyRequest                         `json:"key"`
		DiscoverySource httpapi.NullableField[MainstreamDiscoveryPreset] `json:"discovery_source"`
	}
	raw, ok := decodeStrictObject(w, req, &body)
	if !ok {
		return
	}
	defer clear(raw)
	endpoint, input, valid := body.Endpoint.parse()
	// A setup creates its own credential and grants exactly the services of the new entry.
	if !valid || body.Endpoint.ConnectionID.Set || body.Key.CredentialID.Set || body.Key.DiscoverySourceID.Set ||
		body.Key.NativeServices.Set || !body.Key.OwnershipConfirmed.Value ||
		body.Key.ConcurrencyOverflow.Set && !validKeyOverflow(body.Key.ConcurrencyOverflow.Value) ||
		body.Key.RPMOverflow.Set && !validKeyOverflow(body.Key.RPMOverflow.Value) {
		writeResourceError(w, ErrInvalidRequest)
		return
	}
	canonical := struct {
		Name            string                      `json:"name"`
		Endpoint        createEndpointCanonical     `json:"endpoint"`
		Key             createEndpointKeyCanonical  `json:"key"`
		DiscoverySource **MainstreamDiscoveryPreset `json:"discovery_source,omitempty"`
	}{Name: body.Name.Value, Endpoint: endpoint, Key: body.Key.canonical()}
	if !body.Key.Enabled.Set {
		canonical.Key.Enabled = true
	}
	if body.DiscoverySource.Set {
		canonical.DiscoverySource = &body.DiscoverySource.Value
	}
	mutation, ok := controlMutation(w, req, routeConnectionSetup, nil, canonical)
	if !ok {
		return
	}
	defer clear(mutation.CanonicalBody)
	plaintext := []byte(canonical.Key.Secret)
	defer clear(plaintext)
	body.Key.Secret.Value, canonical.Key.Secret = "", ""
	result, err := api.repository.setupConnection(req.Context(), p.UserID, mutation, canonical.Name, input, canonical.Key.input(0, nil, plaintext), canonical.DiscoverySource)
	if err != nil {
		writeResourceError(w, err)
		return
	}
	writeMutation(w, result)
}

func (r *Repository) setupConnection(ctx context.Context, userID int64, mutation ControlMutation, name string,
	entry CreateEndpointInput, key CreateEndpointKeyInput, discovery **MainstreamDiscoveryPreset,
) (MutationResult[connectionSetupResult], error) {
	if !validResourceMutation(mutation, http.MethodPost, routeConnectionSetup) || !validCreateEndpointKey(key) {
		return MutationResult[connectionSetupResult]{}, ErrInvalidRequest
	}
	writer, ok := r.secrets.(SharedSecretWriter)
	if !ok || isNilInterface(writer) {
		return MutationResult[connectionSetupResult]{}, ErrUnavailable
	}
	var baseURL string
	if discovery != nil && *discovery != nil {
		var err error
		baseURL, err = r.baseURLs.ValidateBaseURL((*discovery).BaseURL)
		if err != nil || !validDiscoveryListFormat((*discovery).ListFormat) {
			return MutationResult[connectionSetupResult]{}, ErrInvalidRequest
		}
	}
	return ownerResourceMutation(ctx, r, userID, mutation, http.StatusCreated, "connection", func(ctx context.Context, tx *sql.Tx, now int64) (connectionSetupResult, ResourceOperationResult, error) {
		var out connectionSetupResult
		var receipt ResourceOperationResult
		connectionID, err := createConnectionTx(ctx, tx, userID, ConnectionInput{Name: name}, now)
		if err != nil {
			return out, receipt, err
		}
		entry.ConnectionID = connectionID
		endpoint, err := r.CreateEndpointInTransaction(ctx, tx, userID, entry)
		if err != nil {
			return out, receipt, err
		}
		endpointID, err := parseDecimalID(endpoint.ID)
		if err != nil {
			return out, receipt, err
		}
		stored, err := writer.WriteCredentialSecret(ctx, tx, key.Secret, now)
		if err != nil {
			return out, receipt, err
		}
		credentialID, versionID, err := createCredentialFromSecretTx(ctx, tx, userID, connectionID, key.Note, stored, now)
		if err != nil {
			return out, receipt, err
		}
		key.Secret, key.CredentialID, key.NativeServices = nil, credentialID, &endpoint.NativeServices
		// Omission uses the connector default. Explicit null keeps discovery off.
		if discovery != nil {
			var sourceID *int64
			if *discovery != nil {
				// This source is linked below in the same transaction. Only
				// standalone sources count against the unlinked-source limit.
				id, _, err := createDiscoverySourceTx(ctx, tx, userID, connectionID, credentialID, versionID, "", baseURL, (*discovery).ListFormat, true, now)
				if err != nil {
					return out, receipt, err
				}
				sourceID = &id
			}
			key.DiscoverySourceID = &sourceID
		}
		out.Key, err = r.CreateEndpointKeyInTransaction(ctx, tx, userID, endpointID, key)
		if err != nil {
			return out, receipt, err
		}
		out.Endpoint, err = getEndpointTx(ctx, tx, userID, endpointID)
		if err != nil {
			return out, receipt, err
		}
		receipt = ResourceOperationResult{
			ConnectionID: *out.Endpoint.ConnectionID, EndpointID: endpoint.ID, EndpointKeyID: out.Key.ID,
			CredentialID: out.Key.CredentialID, CredentialVersion: out.Key.CredentialVersion,
		}
		if out.Key.DiscoverySourceID != nil {
			receipt.DiscoverySourceID = *out.Key.DiscoverySourceID
		}
		return out, receipt, nil
	})
}
