// Package logapi projects persisted logical request facts into three distinct
// role-safe read models. It never reads credentials, ciphertext, request or
// response bodies, raw upstream errors, or donor material. Authorized stewards
// can read a charity caller's current account identity through a separate join.
package logapi

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/diagnostic"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/requestkind"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

var (
	ErrInvalid     = errors.New("logapi: invalid request")
	ErrNotFound    = errors.New("logapi: not found")
	ErrForbidden   = errors.New("logapi: forbidden")
	ErrConflict    = errors.New("logapi: state conflict")
	ErrCapacity    = errors.New("logapi: resource limit exceeded")
	ErrUnavailable = errors.New("logapi: unavailable")
	ErrInvariant   = errors.New("logapi: persisted invariant is invalid")
)

type RouteKind = requestkind.Kind

const (
	RouteOpenAIChat        = requestkind.OpenAIChat
	RouteOpenAIEmbeddings  = requestkind.OpenAIEmbeddings
	RouteOpenAIImages      = requestkind.OpenAIImages
	RouteCharityChat       = requestkind.CharityChat
	RouteCharityEmbeddings = requestkind.CharityEmbeddings
	RouteCharityImages     = requestkind.CharityImages
	RouteOpenAIDecisions   = requestkind.OpenAIDecisions
	RouteCharityDecisions  = requestkind.CharityDecisions
	RouteDiscovery         = requestkind.Discovery
)

type ResultClass string

const (
	ResultSuccess   ResultClass = "success"
	ResultFailed    ResultClass = "failed"
	ResultCancelled ResultClass = "cancelled"
)

type ResultKind string

const (
	ResultResponse  ResultKind = "response"
	ResultSynthetic ResultKind = "synthetic"
)

type LogUsage struct {
	SearchUnits           *string        `json:"search_units,omitempty"`
	Modalities            *LogModalities `json:"modalities,omitempty"`
	Pricing               *LogPricing    `json:"pricing,omitempty"`
	UncachedInputTokens   string         `json:"uncached_input_tokens"`
	CacheWriteInputTokens string         `json:"cache_write_input_tokens"`
	CacheReadInputTokens  string         `json:"cache_read_input_tokens"`
	OutputTokens          string         `json:"output_tokens"`
	TotalTokens           string         `json:"total_tokens"`
	UsageUnknown          bool           `json:"usage_unknown"`
	Charge                string         `json:"charge"`
}

type Page[T any] struct {
	Data       []T                  `json:"data"`
	NextCursor *string              `json:"next_cursor"`
	Pagination *pagination.Metadata `json:"pagination,omitempty"`
}

// UserLogRow is a closed implementation interface. Only UserSelfLogRow and
// UserCharityLogRow implement it; callers cannot construct a charity row with
// an attempt_count field or a self row without one.
type UserLogRow interface {
	userLogRow()
}

type UserSelfLogRow struct {
	RejectionFields
	ID                string       `json:"id"`
	RouteKind         RouteKind    `json:"route_kind"`
	CallerResultClass *ResultClass `json:"caller_result_class"`
	CallerStatus      *int         `json:"caller_status"`
	CallerErrorCode   *string      `json:"caller_error_code"`
	StartedAt         int64        `json:"started_at"`
	CompletedAt       *int64       `json:"completed_at"`
	Usage             LogUsage     `json:"usage"`
	Model             string       `json:"model"`
	AttemptCount      string       `json:"attempt_count"`
}

func (UserSelfLogRow) userLogRow() {}

type UserCharityLogRow struct {
	RejectionFields
	ID                string       `json:"id"`
	RouteKind         RouteKind    `json:"route_kind"`
	CallerResultClass *ResultClass `json:"caller_result_class"`
	CallerStatus      *int         `json:"caller_status"`
	CallerErrorCode   *string      `json:"caller_error_code"`
	StartedAt         int64        `json:"started_at"`
	CompletedAt       *int64       `json:"completed_at"`
	Usage             LogUsage     `json:"usage"`
	Model             string       `json:"model"`
}

func (UserCharityLogRow) userLogRow() {}

type UserSelfLogAttempt struct {
	IgnoredParameters *IgnoredParameters  `json:"ignored_parameters,omitempty"`
	ErrorDiagnostics  *diagnostic.Failure `json:"error_diagnostics,omitempty"`
	AttemptSeq        string              `json:"attempt_seq"`
	ResultKind        ResultKind          `json:"result_kind"`
	EndpointKeyID     *string             `json:"endpoint_key_id"`
	EndpointBaseURL   string              `json:"endpoint_base_url"`
	EndpointNote      string              `json:"endpoint_note"`
	KeyNote           string              `json:"key_note"`
	ConnectorType     string              `json:"connector_type"`
	UpstreamModelID   string              `json:"upstream_model_id"`
	StatusCode        *int                `json:"status_code"`
	UpstreamCode      *string             `json:"upstream_code"`
	Diag              *string             `json:"diag"`
	Usage             LogUsage            `json:"usage"`
	StartedAt         int64               `json:"started_at"`
	CompletedAt       int64               `json:"completed_at"`
}

type UserSelfLogDetail struct {
	Delivery          *diagnostic.Delivery     `json:"delivery,omitempty"`
	Request           UserSelfLogRow           `json:"request"`
	Attempts          Page[UserSelfLogAttempt] `json:"attempts"`
	AttemptPagination *pagination.Metadata     `json:"attempt_pagination,omitempty"`
}

type CallerSafeResult struct {
	Class ResultClass `json:"class"`
}

type UserCharityLogDetail struct {
	Delivery         *diagnostic.Delivery `json:"delivery,omitempty"`
	Request          UserCharityLogRow    `json:"request"`
	CallerSafeResult CallerSafeResult     `json:"caller_safe_result"`
}

type UserLogDetail interface {
	userLogDetail()
}

func (UserSelfLogDetail) userLogDetail()    {}
func (UserCharityLogDetail) userLogDetail() {}

type AdminLogRow struct {
	OriginIdentity
	CharityModel   *string `json:"charity_model,omitempty"`
	CharityModelID *string `json:"charity_model_id,omitempty"`
	RejectionFields
	ID                 string          `json:"id"`
	RouteKind          RouteKind       `json:"route_kind"`
	CallerResultClass  *ResultClass    `json:"caller_result_class"`
	CallerStatus       *int            `json:"caller_status"`
	CallerErrorCode    *string         `json:"caller_error_code"`
	StartedAt          int64           `json:"started_at"`
	CompletedAt        *int64          `json:"completed_at"`
	Usage              LogUsage        `json:"usage"`
	UsageTotalMismatch bool            `json:"usage_total_mismatch"`
	UserID             *string         `json:"user_id"`
	AttemptCount       string          `json:"attempt_count"`
	CallerIdentity     *CallerIdentity `json:"caller_identity"`
}

type AdminLogAttempt struct {
	IgnoredParameters  *IgnoredParameters             `json:"ignored_parameters,omitempty"`
	HealthImpact       *AttemptHealthImpact           `json:"health_impact,omitempty"`
	NativeService      string                         `json:"native_service,omitempty"`
	FailureDisablement *diagnostic.FailureDisablement `json:"failure_disablement,omitempty"`
	ErrorDiagnostics   *diagnostic.Failure            `json:"error_diagnostics,omitempty"`
	DonationID         *string                        `json:"donation_id,omitempty"`
	DonationKeyID      *string                        `json:"donation_key_id,omitempty"`
	AttemptSeq         string                         `json:"attempt_seq"`
	ResultKind         ResultKind                     `json:"result_kind"`
	EndpointKeyID      *string                        `json:"endpoint_key_id"`
	EndpointBaseURL    string                         `json:"endpoint_base_url"`
	ConnectorType      string                         `json:"connector_type"`
	UpstreamModelID    string                         `json:"upstream_model_id"`
	StatusCode         *int                           `json:"status_code"`
	UpstreamCode       *string                        `json:"upstream_code"`
	Diag               *string                        `json:"diag"`
	Usage              LogUsage                       `json:"usage"`
	UsageTotalMismatch bool                           `json:"usage_total_mismatch"`
	StartedAt          int64                          `json:"started_at"`
	CompletedAt        int64                          `json:"completed_at"`
}

type AdminLogDetail struct {
	FailureSummary    []AttemptFailureGroup         `json:"failure_summary,omitempty"`
	RouteDecision     *requestattempt.RouteDecision `json:"route_decision,omitempty"`
	Delivery          *diagnostic.Delivery          `json:"delivery,omitempty"`
	Request           AdminLogRow                   `json:"request"`
	Attempts          Page[AdminLogAttempt]         `json:"attempts"`
	AttemptPagination *pagination.Metadata          `json:"attempt_pagination,omitempty"`
}

// Management projections expose the same facts to administrators and stewards.
// Separate DTOs retain explicit role boundaries and independently bound cursors.
type StewardLogRow struct {
	OriginIdentity
	CharityModel   *string `json:"charity_model,omitempty"`
	CharityModelID *string `json:"charity_model_id,omitempty"`
	RejectionFields
	ID                 string          `json:"id"`
	RouteKind          RouteKind       `json:"route_kind"`
	CallerResultClass  *ResultClass    `json:"caller_result_class"`
	CallerStatus       *int            `json:"caller_status"`
	CallerErrorCode    *string         `json:"caller_error_code"`
	StartedAt          int64           `json:"started_at"`
	CompletedAt        *int64          `json:"completed_at"`
	Usage              LogUsage        `json:"usage"`
	UsageTotalMismatch bool            `json:"usage_total_mismatch"`
	UserID             *string         `json:"user_id"`
	AttemptCount       string          `json:"attempt_count"`
	CallerIdentity     *CallerIdentity `json:"caller_identity"`
}

type CallerIdentity struct {
	DiscordNickname *string `json:"discord_nickname"`
	DiscordID       *string `json:"discord_id"`
}

type StewardLogAttempt struct {
	IgnoredParameters  *IgnoredParameters             `json:"ignored_parameters,omitempty"`
	HealthImpact       *AttemptHealthImpact           `json:"health_impact,omitempty"`
	NativeService      string                         `json:"native_service,omitempty"`
	FailureDisablement *diagnostic.FailureDisablement `json:"failure_disablement,omitempty"`
	ErrorDiagnostics   *diagnostic.Failure            `json:"error_diagnostics,omitempty"`
	DonationID         *string                        `json:"donation_id,omitempty"`
	DonationKeyID      *string                        `json:"donation_key_id,omitempty"`
	AttemptSeq         string                         `json:"attempt_seq"`
	ResultKind         ResultKind                     `json:"result_kind"`
	EndpointKeyID      *string                        `json:"endpoint_key_id"`
	EndpointBaseURL    string                         `json:"endpoint_base_url"`
	ConnectorType      string                         `json:"connector_type"`
	UpstreamModelID    string                         `json:"upstream_model_id"`
	StatusCode         *int                           `json:"status_code"`
	UpstreamCode       *string                        `json:"upstream_code"`
	Diag               *string                        `json:"diag"`
	Usage              LogUsage                       `json:"usage"`
	UsageTotalMismatch bool                           `json:"usage_total_mismatch"`
	StartedAt          int64                          `json:"started_at"`
	CompletedAt        int64                          `json:"completed_at"`
}

type StewardLogDetail struct {
	FailureSummary    []AttemptFailureGroup         `json:"failure_summary,omitempty"`
	RouteDecision     *requestattempt.RouteDecision `json:"route_decision,omitempty"`
	Delivery          *diagnostic.Delivery          `json:"delivery,omitempty"`
	Request           StewardLogRow                 `json:"request"`
	Attempts          Page[StewardLogAttempt]       `json:"attempts"`
	AttemptPagination *pagination.Metadata          `json:"attempt_pagination,omitempty"`
}

type ListFilter struct {
	Operation          contract.Operation
	ErrorCategory      string
	ErrorPhase         string
	CharityModel       *string
	Phase              string
	Outcome            string
	UserID             *int64
	DiscordID          *string
	EndpointKeyID      *int64
	EndpointBaseURL    *string
	UpstreamModel      *string
	Model              *string
	ErrorCode          *string
	Status             *int
	UsageTotalMismatch *bool
	From               *int64
	To                 *int64
	Cursor             string
	Limit              int
	Page               *pagination.Request
}

type AttemptFilter struct {
	Cursor   string
	Limit    int
	Page     *pagination.Request
	FocusSeq int64
}

type UserPrincipal = resources.UserPrincipal
type AuthorizedUserHandler = resources.AuthorizedUserHandler
type UserRouteRegistrar = resources.UserRouteRegistrar

type AdminRouteRegistrar interface {
	RegisterAdminRoute(method, pattern string, handler http.Handler) error
}

type StewardAuthorizer interface {
	AuthorizeStewardRead(context.Context, *sql.Tx, int64) error
	AuthorizeStewardLogRead(context.Context, *sql.Tx, int64) (redactUpstreamIPv4 bool, err error)
}
