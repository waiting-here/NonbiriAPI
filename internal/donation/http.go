package donation

import (
	"crypto/sha256"
	"errors"
	"fmt"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"net/http"
	"strings"
)

type httpAPI struct{ service *Service }

func RegisterOwnerRoutes(registrar UserRouteRegistrar, service *Service) error {
	if nilDependency(registrar) || service == nil {
		return errors.New("donation: owner registrar and service are required")
	}
	api := &httpAPI{service: service}
	routes := []struct {
		method, pattern string
		handler         AuthorizedUserHandler
	}{
		{http.MethodPut, routeOwnerHistory, api.setOwnerHistory},
		{http.MethodPost, routeOwnerHistoryBatch, api.ownerHistoryBatch},
		{http.MethodGet, routeDonations, api.listOwner},
		{http.MethodPost, routeDonations, api.createOwner},
		{http.MethodGet, routeDonation, api.getOwner},
		{http.MethodGet, routeOwnerKeys, api.keysOwner},
		{http.MethodGet, routeOwnerUses, api.usesPageHandler(recurringOwner)},
		{http.MethodPost, routeOwnerUses, api.appendUses},
		{http.MethodPost, routeOwnerUses + "/status", api.appendUsesStatus},
		{http.MethodPatch, routeOwnerUse, api.useMutationHandler(recurringOwner, "patch")},
		{http.MethodPost, routeOwnerUse + "/status", api.useStatusHandler(recurringOwner, "patch")},
		{http.MethodDelete, routeOwnerUse + "/pending", api.useMutationHandler(recurringOwner, "cancel")},
		{http.MethodPost, routeOwnerUse + "/pending/status", api.useStatusHandler(recurringOwner, "cancel")},
		{http.MethodPost, routeOwnerUse + "/failure-streak-reset", api.useMutationHandler(recurringOwner, "reset")},
		{http.MethodPost, routeOwnerUse + "/failure-streak-reset/status", api.useStatusHandler(recurringOwner, "reset")},
		{http.MethodPost, routeOwnerUse + "/rate-limit-release", api.useMutationHandler(recurringOwner, "release_rate_limit")},
		{http.MethodPost, routeOwnerUse + "/rate-limit-release/status", api.useStatusHandler(recurringOwner, "release_rate_limit")},
		{http.MethodPost, routeOwnerFailureReset, api.failureResetOwner},
		{http.MethodPatch, routeOwnerFailurePolicy, api.failurePolicyOwner},
		{http.MethodGet, routeOwnerRecurring, api.recurringOwner},
		{http.MethodGet, routeOwnerModelLimits, api.modelLimitsHandler(recurringOwner)},
		{http.MethodPatch, routeDonation, api.editOwner},
		{http.MethodPost, routeWithdraw, api.withdrawOwner},
		{http.MethodPost, routeTerminate, api.terminateOwner},
	}
	for _, route := range routes {
		if err := registrar.RegisterUserRoute(route.method, route.pattern, route.handler); err != nil {
			return registerError("donation", route.method, route.pattern, err)
		}
	}
	return nil
}

func RegisterAdminRoutes(registrar AdminRouteRegistrar, service *Service) error {
	if nilDependency(registrar) || service == nil {
		return errors.New("donation: admin registrar and service are required")
	}
	api := &httpAPI{service: service}
	routes := []struct {
		method, pattern string
		handler         http.HandlerFunc
	}{
		{http.MethodGet, routeAdminDonations, api.listAdmin},
		{http.MethodGet, routeAdminUserDonations, api.adminUseHandler(api.userHistoryHandler(reviewerAdmin, false))},
		{http.MethodGet, routeAdminUserDonations + "/{id}", api.adminUseHandler(api.userHistoryHandler(reviewerAdmin, true))},
		{http.MethodPost, routeAdminDiscoverySelection, api.discoverySelectionAdmin},
		{http.MethodGet, routeAdminSources, api.sourcesAdmin},
		{http.MethodGet, routeAdminSourceKeys, api.sourceKeysAdmin},
		{http.MethodGet, routeAdminKeys, api.keysAdmin},
		{http.MethodPatch, routeAdminUses + "/{useId}", api.adminUseHandler(api.useMutationHandler(reviewerAdmin, "rerank_path"))},
		{http.MethodPost, routeAdminUses + "/{useId}/status", api.adminUseHandler(api.useStatusHandler(reviewerAdmin, "rerank_path"))},
		{http.MethodGet, routeAdminUses, api.adminUseHandler(api.usesPageHandler(reviewerAdmin))},
		{http.MethodPost, routeAdminUses + "/review", api.adminUseHandler(api.useReviewHandler(reviewerAdmin))},
		{http.MethodPost, routeAdminUses + "/{useId}/failure-streak-reset", api.adminUseHandler(api.useMutationHandler(reviewerAdmin, "reset"))},
		{http.MethodPost, routeAdminUses + "/{useId}/failure-streak-reset/status", api.adminUseHandler(api.useStatusHandler(reviewerAdmin, "reset"))},
		{http.MethodPost, routeAdminUses + "/{useId}/rate-limit-release", api.adminUseHandler(api.useMutationHandler(reviewerAdmin, "release_rate_limit"))},
		{http.MethodPost, routeAdminUses + "/{useId}/rate-limit-release/status", api.adminUseHandler(api.useStatusHandler(reviewerAdmin, "release_rate_limit"))},
		{http.MethodPost, routeAdminFailureReset, api.failureResetAdmin},
		{http.MethodPost, routeAdminFailureReset + "/selection", api.failureSelectionAdmin},
		{http.MethodGet, routeAdminBadge, api.badgeAdmin},
		{http.MethodPost, routeAdminProcessed, api.processAdmin},
		{http.MethodGet, routeAdminDonation, api.getAdmin},
		{http.MethodGet, routeAdminRecurring, api.recurringAdmin},
		{http.MethodGet, routeAdminModelLimits, api.adminUseHandler(api.modelLimitsHandler(reviewerAdmin))},
		{http.MethodPut, routeAdminModelLimits, api.adminUseHandler(api.modelLimitsHandler(reviewerAdmin))},
		{http.MethodPut, routeAdminRecurring, api.replaceRecurringAdmin},
		{http.MethodPost, routeAdminReview, api.reviewAdmin},
		{http.MethodPost, routeAdminPendingReview, api.adminUseHandler(api.pendingReviewHandler(reviewerAdmin))},
		{http.MethodPost, routeAdminPendingReview + "/status", api.adminUseHandler(api.pendingReviewStatusHandler(reviewerAdmin))},
		{http.MethodPatch, routeAdminKey, api.manageKeyAdmin},
		{http.MethodGet, routeAdminKeyCatalog, api.adminUseHandler(api.keyCatalogHandler(reviewerAdmin))},
		{http.MethodPatch, routeAdminFailurePolicy, api.failurePolicyAdmin},
	}
	for _, route := range routes {
		if err := registrar.RegisterAdminRoute(route.method, route.pattern, route.handler); err != nil {
			return registerError("donation", route.method, route.pattern, err)
		}
	}
	return nil
}

func RegisterStewardRoutes(registrar UserRouteRegistrar, service *Service) error {
	if nilDependency(registrar) || service == nil {
		return errors.New("donation: steward registrar and service are required")
	}
	api := &httpAPI{service: service}
	routes := []struct {
		method, pattern string
		handler         AuthorizedUserHandler
	}{
		{http.MethodGet, routeStewardDonations, api.listSteward},
		{http.MethodGet, routeStewardUserDonations, api.userHistoryHandler(reviewerSteward, false)},
		{http.MethodGet, routeStewardUserDonations + "/{id}", api.userHistoryHandler(reviewerSteward, true)},
		{http.MethodPost, routeStewardDiscoverySelection, api.discoverySelectionSteward},
		{http.MethodGet, routeStewardSources, api.sourcesSteward},
		{http.MethodGet, routeStewardSourceKeys, api.sourceKeysSteward},
		{http.MethodGet, routeStewardKeys, api.keysSteward},
		{http.MethodPatch, routeStewardUses + "/{useId}", api.useMutationHandler(reviewerSteward, "rerank_path")},
		{http.MethodPost, routeStewardUses + "/{useId}/status", api.useStatusHandler(reviewerSteward, "rerank_path")},
		{http.MethodGet, routeStewardUses, api.usesPageHandler(reviewerSteward)},
		{http.MethodPost, routeStewardUses + "/review", api.useReviewHandler(reviewerSteward)},
		{http.MethodPost, routeStewardUses + "/{useId}/failure-streak-reset", api.useMutationHandler(reviewerSteward, "reset")},
		{http.MethodPost, routeStewardUses + "/{useId}/failure-streak-reset/status", api.useStatusHandler(reviewerSteward, "reset")},
		{http.MethodPost, routeStewardUses + "/{useId}/rate-limit-release", api.useMutationHandler(reviewerSteward, "release_rate_limit")},
		{http.MethodPost, routeStewardUses + "/{useId}/rate-limit-release/status", api.useStatusHandler(reviewerSteward, "release_rate_limit")},
		{http.MethodPost, routeStewardFailureReset, api.failureResetSteward},
		{http.MethodPost, routeStewardFailureReset + "/selection", api.failureSelectionSteward},
		{http.MethodGet, routeStewardBadge, api.badgeSteward},
		{http.MethodPost, routeStewardProcessed, api.processSteward},
		{http.MethodGet, routeStewardDonation, api.getSteward},
		{http.MethodGet, routeStewardRecurring, api.recurringSteward},
		{http.MethodGet, routeStewardModelLimits, api.modelLimitsHandler(reviewerSteward)},
		{http.MethodPut, routeStewardModelLimits, api.modelLimitsHandler(reviewerSteward)},
		{http.MethodPut, routeStewardRecurring, api.replaceRecurringSteward},
		{http.MethodPost, routeStewardReview, api.reviewSteward},
		{http.MethodPost, routeStewardPendingReview, api.pendingReviewHandler(reviewerSteward)},
		{http.MethodPost, routeStewardPendingReview + "/status", api.pendingReviewStatusHandler(reviewerSteward)},
		{http.MethodPatch, routeStewardKey, api.manageKeySteward},
		{http.MethodGet, routeStewardKey, api.keySteward},
		{http.MethodGet, routeStewardKeyCatalog, api.keyCatalogHandler(reviewerSteward)},
		{http.MethodPatch, routeStewardFailurePolicy, api.failurePolicySteward},
	}
	for _, route := range routes {
		if scopedDonationRoute(route.pattern) {
			route.handler = scopeHandler(route.handler)
		}
		if err := registrar.RegisterUserRoute(route.method, route.pattern, route.handler); err != nil {
			return registerError("donation", route.method, route.pattern, err)
		}
	}
	return nil
}

func (api *httpAPI) listOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	if !requireNoBody(writer, request) {
		return
	}
	values, ok := requestQuery(writer, request)
	if !ok {
		return
	}
	if api.listNumbered(writer, request, principal, recurringOwner, values) {
		return
	}
	limit, cursor, ok := parsePage(values, "cursor", "limit")
	if !ok {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	now, err := api.service.nowUnix()
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	owner := pageOwner(principal.UserID, "owner")
	after, err := api.service.decodeCursor(cursor, "owner-donations", owner, now)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	items, next, err := api.service.ListOwner(request.Context(), principal.UserID, after, limit)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	page := Page[Donation]{Data: items}
	if next > 0 {
		token, err := api.service.encodeCursor("owner-donations", owner, now, next)
		if err != nil {
			writeDonationError(writer, err)
			return
		}
		page.NextCursor = &token
	}
	writeJSON(writer, page)
}

func (api *httpAPI) getOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) || !requireNoBody(writer, request) {
		return
	}
	value, err := api.service.GetOwner(request.Context(), principal.UserID, id)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeJSON(writer, value)
}

type createKeyWire struct {
	NativeServices          requiredField[[]contract.NativeService] `json:"native_services"`
	CredentialID            requiredField[string]                   `json:"credential_id"`
	CredentialVersion       requiredField[string]                   `json:"credential_version"`
	GrantRevision           requiredField[string]                   `json:"grant_revision"`
	DiscoverySourceID       requiredField[string]                   `json:"discovery_source_id"`
	DiscoverySourceRevision requiredField[string]                   `json:"discovery_source_revision"`
	FailureDisableThreshold requiredField[string]                   `json:"failure_disable_threshold"`
	EndpointKeyID           requiredField[string]                   `json:"endpoint_key_id"`
	ExpiresAt               nullableField[int64]                    `json:"expires_at"`
}

type createWire struct {
	DiscordPublicThanks requiredField[bool]            `json:"discord_public_thanks"`
	Description         requiredField[string]          `json:"description"`
	Keys                requiredField[[]createKeyWire] `json:"keys"`
	OwnershipAuthorized requiredField[bool]            `json:"ownership_authorized"`
}

func (api *httpAPI) createOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	if !requireEmptyQuery(writer, request) {
		return
	}
	var wire createWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	if !wire.Description.Set || !wire.Keys.Set || !wire.OwnershipAuthorized.Set || !wire.DiscordPublicThanks.Set {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	keys := make([]CreateKeyInput, len(wire.Keys.Value))
	canonicalKeys := make([]map[string]any, len(wire.Keys.Value))
	for index, key := range wire.Keys.Value {
		id, err := requiredID(key.EndpointKeyID)
		if err != nil || !key.ExpiresAt.Set {
			writeDonationError(writer, ErrInvalidRequest)
			return
		}
		keys[index] = CreateKeyInput{EndpointKeyID: id, ExpiresAt: key.ExpiresAt.Value}
		canonicalKeys[index] = map[string]any{"endpoint_key_id": key.EndpointKeyID.Value, "expires_at": key.ExpiresAt.Value}
		if key.NativeServices.Set {
			if len(key.NativeServices.Value) == 0 {
				writeDonationError(writer, ErrInvalidRequest)
				return
			}
			keys[index].NativeServices = key.NativeServices.Value
			canonicalKeys[index]["native_services"] = key.NativeServices.Value
		}
		if key.CredentialID.Set || key.CredentialVersion.Set || key.GrantRevision.Set {
			credentialID, e1 := requiredID(key.CredentialID)
			version, e2 := requiredID(key.CredentialVersion)
			grant, e3 := requiredID(key.GrantRevision)
			if e1 != nil || e2 != nil || e3 != nil {
				writeDonationError(writer, ErrInvalidRequest)
				return
			}
			keys[index].CredentialID, keys[index].CredentialVersion, keys[index].GrantRevision = credentialID, version, grant
			canonicalKeys[index]["credential_id"] = key.CredentialID.Value
			canonicalKeys[index]["credential_version"] = key.CredentialVersion.Value
			canonicalKeys[index]["grant_revision"] = key.GrantRevision.Value
		}
		if key.DiscoverySourceID.Set || key.DiscoverySourceRevision.Set {
			source, e1 := requiredID(key.DiscoverySourceID)
			revision, e2 := requiredID(key.DiscoverySourceRevision)
			if e1 != nil || e2 != nil {
				writeDonationError(writer, ErrInvalidRequest)
				return
			}
			keys[index].DiscoverySourceID, keys[index].DiscoverySourceRevision = &source, &revision
			canonicalKeys[index]["discovery_source_id"] = key.DiscoverySourceID.Value
			canonicalKeys[index]["discovery_source_revision"] = key.DiscoverySourceRevision.Value
		}
		if key.FailureDisableThreshold.Set {
			value := key.FailureDisableThreshold.Value
			keys[index].FailureDisableThreshold = &value
			canonicalKeys[index]["failure_disable_threshold"] = value
		}
	}
	canonical := map[string]any{"description": wire.Description.Value, "keys": canonicalKeys,
		"ownership_authorized": wire.OwnershipAuthorized.Value, "discord_public_thanks": wire.DiscordPublicThanks.Value}
	mutation, ok := mutationFor(writer, request, routeDonations, nil, canonical)
	if !ok {
		return
	}
	result, err := api.service.Create(request.Context(), principal.UserID, mutation, CreateInput{
		DiscordPublicThanks: wire.DiscordPublicThanks.Value,
		Description:         wire.Description.Value, Keys: keys, OwnershipAuthorized: wire.OwnershipAuthorized.Value,
	})
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

type editWire struct {
	DiscordPublicThanks requiredField[bool]   `json:"discord_public_thanks"`
	Description         requiredField[string] `json:"description"`
	ExpectedRevision    requiredField[string] `json:"expected_revision"`
}

func (api *httpAPI) editOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var wire editWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	revision, err := requiredRevision(wire.ExpectedRevision)
	if !wire.Description.Set || err != nil {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	canonical := map[string]any{"description": wire.Description.Value, "expected_revision": wire.ExpectedRevision.Value}
	var thanks *bool
	if wire.DiscordPublicThanks.Set {
		thanks = &wire.DiscordPublicThanks.Value
		canonical["discord_public_thanks"] = *thanks
	}
	mutation, ok := mutationFor(writer, request, routeDonation, []int64{id}, canonical)
	if !ok {
		return
	}
	result, err := api.service.Edit(request.Context(), principal.UserID, id, mutation,
		EditInput{Description: wire.Description.Value, ExpectedRevision: revision, DiscordPublicThanks: thanks})
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

type revisionWire struct {
	ExpectedRevision requiredField[string] `json:"expected_revision"`
}

func (api *httpAPI) withdrawOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var wire revisionWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	revision, err := requiredRevision(wire.ExpectedRevision)
	if err != nil {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	canonical := map[string]any{"expected_revision": wire.ExpectedRevision.Value}
	mutation, ok := mutationFor(writer, request, routeWithdraw, []int64{id}, canonical)
	if !ok {
		return
	}
	result, err := api.service.Withdraw(request.Context(), principal.UserID, id, mutation, RevisionInput{ExpectedRevision: revision})
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

type terminateWire struct {
	ExpectedRevision requiredField[string] `json:"expected_revision"`
	Confirmation     requiredField[string] `json:"confirmation"`
}

func (api *httpAPI) terminateOwner(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var wire terminateWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	revision, err := requiredRevision(wire.ExpectedRevision)
	if err != nil || !wire.Confirmation.Set {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	canonical := map[string]any{"expected_revision": wire.ExpectedRevision.Value, "confirmation": wire.Confirmation.Value}
	mutation, ok := mutationFor(writer, request, routeTerminate, []int64{id}, canonical)
	if !ok {
		return
	}
	result, err := api.service.Terminate(request.Context(), principal.UserID, id, mutation,
		TerminateInput{ExpectedRevision: revision, Confirmation: wire.Confirmation.Value})
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

func (api *httpAPI) listAdmin(writer http.ResponseWriter, request *http.Request) {
	api.listRole(writer, request, UserPrincipal{}, reviewerAdmin)
}

func (api *httpAPI) listSteward(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	api.listRole(writer, request, principal, reviewerSteward)
}

func (api *httpAPI) listRole(writer http.ResponseWriter, request *http.Request, principal UserPrincipal, role reviewerRole) {
	if !requireNoBody(writer, request) {
		return
	}
	values, ok := requestQuery(writer, request)
	if !ok {
		return
	}
	if api.listNumbered(writer, request, principal, role, values) {
		return
	}
	limit, cursor, ok := parsePage(values, "status", "handling", "q", "user_id", "discord_id", "cursor", "limit")
	if !ok {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	filter := ManagementFilter{Status: values.Get("status"), Handling: values.Get("handling"), Query: values.Get("q")}
	filter.UserID, filter.DiscordID = values.Get("user_id"), values.Get("discord_id")
	if !validManagementFilter(filter) || values.Has("user_id") && filter.UserID == "" || values.Has("discord_id") && filter.DiscordID == "" {
		writeDonationError(writer, ErrInvalidRequest)
		return
	}
	now, err := api.service.nowUnix()
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	scope, owner := "admin-donations", "admin:status="+filter.Status
	if role == reviewerSteward {
		scope = "steward-donations"
		owner = pageOwner(principal.UserID, "steward:status="+filter.Status)
	}
	if filter.Handling != "" || filter.Query != "" || filter.UserID != "" || filter.DiscordID != "" {
		identity := filter.Handling + "\x00" + filter.Query
		if filter.UserID != "" || filter.DiscordID != "" {
			identity += "\x00" + filter.UserID + "\x00" + filter.DiscordID
		}
		owner += fmt.Sprintf(":filter=%x", sha256.Sum256([]byte(identity)))
	}
	after, err := api.service.decodeCursor(cursor, scope, owner, now)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	if role == reviewerAdmin {
		items, next, err := api.service.ListAdminFiltered(request.Context(), filter, after, limit)
		if err != nil {
			writeDonationError(writer, err)
			return
		}
		page := Page[AdminDonation]{Data: items}
		if !api.setNextCursor(writer, scope, owner, now, next, &page.NextCursor) {
			return
		}
		writeJSON(writer, page)
		return
	}
	items, next, err := api.service.ListStewardFiltered(request.Context(), principal.UserID, filter, after, limit)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	page := Page[StewardDonation]{Data: items}
	if !api.setNextCursor(writer, scope, owner, now, next, &page.NextCursor) {
		return
	}
	writeJSON(writer, page)
}

func (api *httpAPI) setNextCursor(writer http.ResponseWriter, scope, owner string, now, next int64, target **string) bool {
	if next == 0 {
		return true
	}
	token, err := api.service.encodeCursor(scope, owner, now, next)
	if err != nil {
		writeDonationError(writer, err)
		return false
	}
	*target = &token
	return true
}

func (api *httpAPI) getAdmin(writer http.ResponseWriter, request *http.Request) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) || !requireNoBody(writer, request) {
		return
	}
	value, err := api.service.GetAdmin(request.Context(), id)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeJSON(writer, value)
}

func (api *httpAPI) getSteward(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) || !requireNoBody(writer, request) {
		return
	}
	value, err := api.service.GetSteward(request.Context(), principal.UserID, id)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeJSON(writer, value)
}

type reviewKeyWire struct {
	splitTokenWire
	ExpectedReviewRevision requiredField[string] `json:"expected_review_revision"`
	DonationKeyID          requiredField[string] `json:"donation_key_id"`
	PriceLimit             nullableField[string] `json:"price_limit"`
	CallsLimit             nullableField[string] `json:"calls_limit"`
	TokensLimit            nullableField[string] `json:"tokens_limit"`
	TokenReserve           requiredField[int64]  `json:"token_reserve"`
	Enabled                requiredField[bool]   `json:"enabled"`
	SafeNote               requiredField[string] `json:"safe_note"`
	ExpiresAt              nullableField[int64]  `json:"expires_at"`
}

type reviewWire struct {
	Decision         requiredField[string]          `json:"decision"`
	ExpectedRevision requiredField[string]          `json:"expected_revision"`
	Reason           requiredField[string]          `json:"reason"`
	KeySettings      requiredField[[]reviewKeyWire] `json:"key_settings"`
}

func parseReviewWire(wire reviewWire) (ReviewInput, map[string]any, error) {
	if !wire.Decision.Set || !wire.Reason.Set {
		return ReviewInput{}, nil, ErrInvalidRequest
	}
	wire.Reason.Value = strings.ReplaceAll(strings.ReplaceAll(wire.Reason.Value, "\r\n", "\n"), "\r", "\n")
	revision, err := requiredRevision(wire.ExpectedRevision)
	if err != nil {
		return ReviewInput{}, nil, err
	}
	canonical := map[string]any{"decision": wire.Decision.Value, "expected_revision": wire.ExpectedRevision.Value,
		"reason": wire.Reason.Value}
	input := ReviewInput{Decision: wire.Decision.Value, ExpectedRevision: revision, Reason: wire.Reason.Value}
	switch wire.Decision.Value {
	case "reject", "force_reject":
		if wire.KeySettings.Set {
			return ReviewInput{}, nil, ErrInvalidRequest
		}
	case "approve":
		if !wire.KeySettings.Set {
			return ReviewInput{}, nil, ErrInvalidRequest
		}
		settings := make([]KeySetting, len(wire.KeySettings.Value))
		canonicalSettings := make([]map[string]any, len(wire.KeySettings.Value))
		for index, setting := range wire.KeySettings.Value {
			id, err := requiredID(setting.DonationKeyID)
			if err != nil || !setting.PriceLimit.Set || !setting.CallsLimit.Set || !setting.TokensLimit.Set ||
				!setting.TokenReserve.Set || !setting.Enabled.Set || !setting.SafeNote.Set || !setting.ExpiresAt.Set {
				return ReviewInput{}, nil, ErrInvalidRequest
			}
			settings[index] = KeySetting{DonationKeyID: id, PriceLimit: setting.PriceLimit.Value,
				CallsLimit: setting.CallsLimit.Value, TokensLimit: setting.TokensLimit.Value,
				TokenReserve: setting.TokenReserve.Value, Enabled: setting.Enabled.Value, SafeNote: setting.SafeNote.Value,
				ExpiresAt: setting.ExpiresAt.Value}
			canonicalSettings[index] = map[string]any{"donation_key_id": setting.DonationKeyID.Value,
				"price_limit": setting.PriceLimit.Value, "calls_limit": setting.CallsLimit.Value,
				"tokens_limit": setting.TokensLimit.Value, "token_reserve": setting.TokenReserve.Value,
				"enabled": setting.Enabled.Value, "safe_note": setting.SafeNote.Value, "expires_at": setting.ExpiresAt.Value}
			split, fields, err := splitTokenInput(setting.splitTokenWire)
			if err != nil {
				return ReviewInput{}, nil, err
			}
			if setting.ExpectedReviewRevision.Set {
				expected, err := requiredRevision(setting.ExpectedReviewRevision)
				if err != nil {
					return ReviewInput{}, nil, err
				}
				settings[index].ExpectedReviewRevision = &expected
				canonicalSettings[index]["expected_review_revision"] = setting.ExpectedReviewRevision.Value
			}
			settings[index].SplitTokens = split
			for name, value := range fields {
				canonicalSettings[index][name] = value
			}
		}
		input.KeySettings = settings
		canonical["key_settings"] = canonicalSettings
	default:
		return ReviewInput{}, nil, ErrInvalidRequest
	}
	return input, canonical, nil
}

func (api *httpAPI) reviewAdmin(writer http.ResponseWriter, request *http.Request) {
	api.reviewRole(writer, request, UserPrincipal{}, reviewerAdmin)
}

func (api *httpAPI) reviewSteward(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	api.reviewRole(writer, request, principal, reviewerSteward)
}

func (api *httpAPI) reviewRole(writer http.ResponseWriter, request *http.Request, principal UserPrincipal, role reviewerRole) {
	id, ok := parsePathID(writer, request, "id")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var wire reviewWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	input, canonical, err := parseReviewWire(wire)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	summary := "审批捐赠"
	switch input.Decision {
	case "approve":
		summary = "批准捐赠"
	case "reject":
		summary = "拒绝捐赠"
	case "force_reject":
		summary = "撤销捐赠批准"
	}
	managementlog.SetAction(request.Context(), "review."+input.Decision, summary)
	route := routeAdminReview
	if role == reviewerSteward {
		route = routeStewardReview
	}
	mutation, ok := mutationFor(writer, request, route, []int64{id}, canonical)
	if !ok {
		return
	}
	if role == reviewerAdmin {
		result, err := api.service.ReviewAdmin(request.Context(), mutation, id, input)
		if err != nil {
			writeDonationError(writer, err)
			return
		}
		writeMutation(writer, result)
		return
	}
	result, err := api.service.ReviewSteward(request.Context(), principal.UserID, id, mutation, input)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

type keyManagementWire struct {
	splitTokenWire
	ExpectedRevision          requiredField[string] `json:"expected_revision"`
	ExpectedKeyLimitsRevision requiredField[string] `json:"expected_key_limits_revision"`
	MaxConcurrency            requiredField[int64]  `json:"max_concurrency"`
	MaxRPM                    requiredField[int64]  `json:"max_rpm"`
	ConcurrencyOverflow       requiredField[string] `json:"concurrency_overflow"`
	RPMOverflow               requiredField[string] `json:"rpm_overflow"`
	ConcurrencyQueueLimit     requiredField[int64]  `json:"concurrency_queue_limit"`
	RPMQueueLimit             requiredField[int64]  `json:"rpm_queue_limit"`
	Enabled                   requiredField[bool]   `json:"enabled"`
	PriceLimit                nullableField[string] `json:"price_limit"`
	CallsLimit                nullableField[string] `json:"calls_limit"`
	TokensLimit               nullableField[string] `json:"tokens_limit"`
	TokenReserve              requiredField[int64]  `json:"token_reserve"`
	SafeNote                  requiredField[string] `json:"safe_note"`
	ExpiresAt                 nullableField[int64]  `json:"expires_at"`
	ResetFailureStreak        requiredField[bool]   `json:"reset_failure_streak"`
}

func parseKeyManagementWire(wire keyManagementWire) (KeyManagementInput, map[string]any, error) {
	split, fields, splitErr := splitTokenInput(wire.splitTokenWire)
	if splitErr != nil {
		return KeyManagementInput{}, nil, splitErr
	}
	revision, err := requiredRevision(wire.ExpectedRevision)
	if err != nil || !wire.Enabled.Set && !wire.PriceLimit.Set && !wire.CallsLimit.Set && !wire.TokensLimit.Set &&
		!wire.TokenReserve.Set && !wire.SafeNote.Set && !wire.ExpiresAt.Set && !wire.ResetFailureStreak.Set && !wire.MaxConcurrency.Set && !wire.MaxRPM.Set && !wire.ConcurrencyOverflow.Set && !wire.RPMOverflow.Set && !wire.ConcurrencyQueueLimit.Set && !wire.RPMQueueLimit.Set && !splitTokenChanged(split) ||
		wire.ResetFailureStreak.Set && !wire.ResetFailureStreak.Value {
		return KeyManagementInput{}, nil, ErrInvalidRequest
	}
	input := split
	input.ExpectedRevision, input.ResetFailureStreak = revision, wire.ResetFailureStreak.Set
	canonical := fields
	canonical["expected_revision"] = wire.ExpectedRevision.Value
	if wire.ExpectedKeyLimitsRevision.Set {
		input.ExpectedKeyLimitsRevision, err = requiredRevision(wire.ExpectedKeyLimitsRevision)
		if err != nil {
			return KeyManagementInput{}, nil, err
		}
		canonical["expected_key_limits_revision"] = wire.ExpectedKeyLimitsRevision.Value
	}
	if wire.MaxConcurrency.Set {
		value := wire.MaxConcurrency.Value
		input.MaxConcurrency = &value
		canonical["max_concurrency"] = value
	}
	if wire.MaxRPM.Set {
		value := wire.MaxRPM.Value
		input.MaxRPM = &value
		canonical["max_rpm"] = value
	}
	if wire.ConcurrencyOverflow.Set {
		value := wire.ConcurrencyOverflow.Value
		input.ConcurrencyOverflow = &value
		canonical["concurrency_overflow"] = value
	}
	if wire.RPMOverflow.Set {
		value := wire.RPMOverflow.Value
		input.RPMOverflow = &value
		canonical["rpm_overflow"] = value
	}
	if wire.ConcurrencyQueueLimit.Set {
		value := wire.ConcurrencyQueueLimit.Value
		input.ConcurrencyQueueLimit = &value
		canonical["concurrency_queue_limit"] = value
	}
	if wire.RPMQueueLimit.Set {
		value := wire.RPMQueueLimit.Value
		input.RPMQueueLimit = &value
		canonical["rpm_queue_limit"] = value
	}
	if !validSharedKeyLimits(input) {
		return KeyManagementInput{}, nil, ErrInvalidRequest
	}
	if wire.Enabled.Set {
		value := wire.Enabled.Value
		input.Enabled = &value
		canonical["enabled"] = value
	}
	if wire.PriceLimit.Set {
		input.PriceLimit = &wire.PriceLimit.Value
		canonical["price_limit"] = wire.PriceLimit.Value
	}
	if wire.CallsLimit.Set {
		input.CallsLimit = &wire.CallsLimit.Value
		canonical["calls_limit"] = wire.CallsLimit.Value
	}
	if wire.TokensLimit.Set {
		input.TokensLimit = &wire.TokensLimit.Value
		canonical["tokens_limit"] = wire.TokensLimit.Value
	}
	if wire.TokenReserve.Set {
		value := wire.TokenReserve.Value
		input.TokenReserve = &value
		canonical["token_reserve"] = value
	}
	if wire.SafeNote.Set {
		value := wire.SafeNote.Value
		input.SafeNote = &value
		canonical["safe_note"] = value
	}
	if wire.ExpiresAt.Set {
		input.ExpiresAt = &wire.ExpiresAt.Value
		canonical["expires_at"] = wire.ExpiresAt.Value
	}
	if wire.ResetFailureStreak.Set {
		canonical["reset_failure_streak"] = true
	}
	return input, canonical, nil
}

func (api *httpAPI) manageKeyAdmin(writer http.ResponseWriter, request *http.Request) {
	api.manageKeyRole(writer, request, UserPrincipal{}, reviewerAdmin)
}

func (api *httpAPI) manageKeySteward(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	api.manageKeyRole(writer, request, principal, reviewerSteward)
}

func (api *httpAPI) manageKeyRole(writer http.ResponseWriter, request *http.Request, principal UserPrincipal, role reviewerRole) {
	donationID, ok := parsePathID(writer, request, "id")
	if !ok {
		return
	}
	keyID, ok := parsePathID(writer, request, "keyId")
	if !ok || !requireEmptyQuery(writer, request) {
		return
	}
	var wire keyManagementWire
	if !decodeStrictObject(writer, request, &wire) {
		return
	}
	input, canonical, err := parseKeyManagementWire(wire)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	route := routeAdminKey
	if role == reviewerSteward {
		route = routeStewardKey
	}
	mutation, ok := mutationFor(writer, request, route, []int64{donationID, keyID}, canonical)
	if !ok {
		return
	}
	if role == reviewerAdmin {
		result, err := api.service.ManageKeyAdmin(request.Context(), donationID, keyID, mutation, input)
		if err != nil {
			writeDonationError(writer, err)
			return
		}
		writeMutation(writer, result)
		return
	}
	result, err := api.service.ManageKeySession(request.Context(), principal.UserID, donationID, keyID, mutation, input)
	if err != nil {
		writeDonationError(writer, err)
		return
	}
	writeMutation(writer, result)
}

func requiredRevision(field requiredField[string]) (int64, error) {
	if !field.Set {
		return 0, ErrInvalidRequest
	}
	return parseCanonicalID(field.Value)
}

func requiredID(field requiredField[string]) (int64, error) {
	if !field.Set {
		return 0, ErrInvalidRequest
	}
	return parseCanonicalID(field.Value)
}
