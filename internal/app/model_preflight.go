package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/charityrouting"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/modelname"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
)

const userModelPreflightRoute = "/api/model-preflight"

type modelPreflightResponse struct {
	Model                           string        `json:"model"`
	Scope                           string        `json:"scope"`
	Found                           bool          `json:"found"`
	HasCallerKey                    bool          `json:"has_caller_key"`
	CallerKeyDisplay                string        `json:"caller_key_display,omitempty"`
	FeatureEnabled                  bool          `json:"feature_enabled"`
	CharitySuspended                bool          `json:"charity_suspended"`
	ModelEnabled                    bool          `json:"model_enabled"`
	UserLevel                       int           `json:"user_level"`
	AllowedLevels                   []int         `json:"allowed_levels"`
	LevelAllowed                    bool          `json:"level_allowed"`
	PricingMode                     string        `json:"pricing_mode,omitempty"`
	RequiredMilli                   int64         `json:"required_milli"`
	BalanceSufficient               bool          `json:"balance_sufficient"`
	CurrentlyAvailable              bool          `json:"currently_available"`
	Availability                    string        `json:"availability"`
	AutoIgnoreUnsupportedParameters bool          `json:"auto_ignore_unsupported_parameters"`
	ModelTypes                      modeltype.Set `json:"model_types"`
	UsableTypes                     modeltype.Set `json:"usable_types"`
	ChatMinimumChars                *int          `json:"chat_minimum_chars,omitempty"`
	RequestedTypeSupported          bool          `json:"requested_type_supported"`
	PersonalModelID                 string        `json:"personal_model_id,omitempty"`
}

func (a *application) registerModelPreflightRoute(store *db.Store, roleAuthorizer *roleFinalTxAuthorizer) error {
	return a.authRuntime.RegisterUserRoute(http.MethodGet, userModelPreflightRoute, func(w http.ResponseWriter, r *http.Request, principal resources.UserPrincipal) {
		a.serveModelPreflight(store, roleAuthorizer, w, r, principal)
	})
}

func (a *application) serveModelPreflight(store *db.Store, roleAuthorizer *roleFinalTxAuthorizer, w http.ResponseWriter, r *http.Request, principal resources.UserPrincipal) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		httperr.WriteError(w, httperr.New(httperr.CodeMethodNotAllowed, "method not allowed"))
		return
	}
	if principal.UserID <= 0 {
		httperr.WriteError(w, httperr.New(httperr.CodeUnauthorized, "authentication required"))
		return
	}
	modelName, requestedType, ok := parseModelPreflightQuery(r.URL.RawQuery)
	if !ok || requestCarriesBody(r) {
		httperr.WriteError(w, httperr.New(httperr.CodeInvalidRequest, "invalid request"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	tx, err := store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		writeModelPreflightError(w, err)
		return
	}
	defer tx.Rollback()

	if err := roleAuthorizer.authorize(ctx, tx, principal.UserID, authz.ActorUserSession, authz.RoleUser); err != nil {
		writeModelPreflightError(w, err)
		return
	}

	hasCallerKey, callerKeyDisplay, err := readCallerKeySummaryTx(ctx, tx, principal.UserID)
	if err != nil {
		writeModelPreflightError(w, err)
		return
	}

	now := time.Now().Unix()
	if a.activityRuntime != nil && a.activityRuntime.now != nil {
		now = a.activityRuntime.now().Unix()
	}

	out := modelPreflightResponse{
		Model:                  modelName,
		HasCallerKey:           hasCallerKey,
		CallerKeyDisplay:       callerKeyDisplay,
		FeatureEnabled:         true,
		ModelEnabled:           true,
		AllowedLevels:          []int{},
		LevelAllowed:           true,
		BalanceSufficient:      true,
		Availability:           "not_found",
		ModelTypes:             modeltype.Set{},
		UsableTypes:            modeltype.Set{},
		RequestedTypeSupported: true,
	}

	if modelname.IsCharity(modelName) {
		out.Scope = "charity"
		facts, err := a.charityRouting.ModelPreflightTx(ctx, tx, principal.UserID, modelName, now)
		if err != nil {
			writeModelPreflightError(w, err)
			return
		}
		out.Found = facts.Found
		out.FeatureEnabled = facts.FeatureEnabled
		out.CharitySuspended = facts.CharitySuspended
		out.ModelEnabled = facts.ModelEnabled
		out.UserLevel = facts.UserLevel
		out.AllowedLevels = facts.AllowedLevels
		out.LevelAllowed = facts.LevelAllowed
		out.PricingMode = facts.PricingMode
		out.RequiredMilli = facts.RequiredMilli
		out.BalanceSufficient = facts.BalanceSufficient
		out.CurrentlyAvailable = facts.CurrentlyAvailable
		out.Availability = facts.Availability
		out.AutoIgnoreUnsupportedParameters = facts.AutoIgnoreUnsupportedParameters
		out.ModelTypes = facts.ModelTypes.Clone()
		out.UsableTypes = facts.UsableTypes.Clone()
		out.ChatMinimumChars = facts.ChatMinimumChars
	} else {
		out.Scope = "personal"
		var level int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(level,auto_level) FROM users WHERE id=?`, principal.UserID).Scan(&level); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				writeModelPreflightError(w, authz.ErrUnauthorized)
				return
			}
			writeModelPreflightError(w, err)
			return
		}
		out.UserLevel = level
		facts, usable, err := routing.ModelSupplyTx(ctx, tx, principal.UserID, modelName)
		if err != nil && !errors.Is(err, routing.ErrNotFound) {
			writeModelPreflightError(w, err)
			return
		}
		if err == nil {
			out.Found = true
			out.PersonalModelID = strconv.FormatInt(facts.ModelID(), 10)
			out.AutoIgnoreUnsupportedParameters = facts.AutoIgnoreUnsupportedParameters()
			out.ModelTypes = facts.ModelTypes()
			out.UsableTypes = usable
			out.CurrentlyAvailable = len(usable) > 0
			out.Availability = "unbound"
			if out.CurrentlyAvailable {
				out.Availability = "available"
			}
		}
	}

	if requestedType != nil && out.Found {
		out.RequestedTypeSupported = out.ModelTypes.Supports(*requestedType)
		if out.CurrentlyAvailable && !out.UsableTypes.Supports(*requestedType) {
			out.CurrentlyAvailable = false
			out.Availability = "no_usable_key"
			if out.Scope == "personal" {
				out.Availability = "unbound"
			}
		}
	}

	if err := tx.Commit(); err != nil {
		writeModelPreflightError(w, err)
		return
	}
	httperr.WriteJSON(w, http.StatusOK, out)
}

func parseModelPreflightQuery(raw string) (string, *connectorcontract.Operation, bool) {
	if raw == "" || len(raw) > 1024 {
		return "", nil, false
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return "", nil, false
	}
	var modelName string
	var requestedType *connectorcontract.Operation
	for key, entries := range values {
		if len(entries) != 1 {
			return "", nil, false
		}
		switch key {
		case "model":
			modelName = entries[0]
		case "model_type":
			if entries[0] == "" {
				continue
			}
			op := connectorcontract.Operation(entries[0])
			if !op.Valid() {
				return "", nil, false
			}
			requestedType = &op
		default:
			return "", nil, false
		}
	}
	if !validPreflightModelName(modelName) {
		return "", nil, false
	}
	return modelName, requestedType, true
}

func validPreflightModelName(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	count := utf8.RuneCountInString(value)
	if count < 1 || count > 129 {
		return false
	}
	first, _ := utf8.DecodeRuneInString(value)
	last, _ := utf8.DecodeLastRuneInString(value)
	if unicode.IsSpace(first) || unicode.IsSpace(last) {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || r == 0x7f {
			return false
		}
	}
	return true
}

func readCallerKeySummaryTx(ctx context.Context, tx *sql.Tx, userID int64) (bool, string, error) {
	var hashLength sql.NullInt64
	var head, tail string
	var created sql.NullInt64
	err := tx.QueryRowContext(ctx, `SELECT length(key_hash),display_head,display_tail,key_created_at FROM caller_keys WHERE user_id=?`, userID).
		Scan(&hashLength, &head, &tail, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	if !hashLength.Valid {
		return false, "", nil
	}
	if hashLength.Int64 != sha256.Size || !created.Valid || len(head) != 4 || len(tail) != 4 {
		return false, "", charityrouting.ErrInvariant
	}
	return true, "nbk_" + head + "…" + tail, nil
}

func writeModelPreflightError(w http.ResponseWriter, err error) {
	httperr.WriteMapped(w, err,
		httperr.Mapping{Err: authz.ErrUnauthorized, Code: httperr.CodeUnauthorized, Message: "authentication required"},
		httperr.Mapping{Err: charityrouting.ErrUnauthorized, Code: httperr.CodeUnauthorized, Message: "authentication required"},
		httperr.Mapping{Err: authz.ErrForbidden, Code: httperr.CodeForbidden, Message: "forbidden"},
		httperr.Mapping{Err: charityrouting.ErrInvalidRequest, Code: httperr.CodeInvalidRequest, Message: "invalid request"},
	)
}
