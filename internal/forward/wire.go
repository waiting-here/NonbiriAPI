package forward

import (
	"encoding/json"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

type wireFailure struct {
	detail          *requestattempt.RejectionDetail
	code            string
	message         string
	chineseMessage  string
	status          int
	diagnostic      string
	upstreamCode    string
	upstreamContext bool
}

func platformFailure(code, message string) wireFailure {
	return wireFailure{code: code, message: message, status: statusForCode(code)}
}

func upstreamWireFailure(status int, message, diagnostic string, exposeContext bool) wireFailure {
	if status < http.StatusBadRequest || status > 599 {
		status = http.StatusBadGateway
	}
	return wireFailure{
		code: httperr.CodeUpstream, message: message, status: status,
		diagnostic: diagnostic, upstreamContext: exposeContext,
	}
}

func writeFailure(writer http.ResponseWriter, failure wireFailure) {
	if writer == nil {
		return
	}
	value := failure.publicError(httperr.Language(writer))
	if failure.code == httperr.CodeUpstream && failure.upstreamContext {
		httperr.WriteUpstreamError(writer, value, failure.status)
		return
	}
	httperr.WriteError(writer, value)
}

func (failure wireFailure) publicError(language string) httperr.Error {
	message := failure.message
	if language == "zh" && failure.chineseMessage != "" {
		message = failure.chineseMessage
	}
	if failure.detail != nil {
		// Revalidate at the response boundary: only fixed server-authored
		// checks and suggestions can become caller-visible explanations.
		if detail := requestattempt.NewDetail(failure.detail.Field, failure.detail.Reason); detail != nil {
			localize := func(text string) string { return httperr.Localize(httperr.New(failure.code, text), language).Message }
			message = detail.Field + ": " + localize(detail.Reason) + ". " + localize(detail.Suggestion)
		}
	}
	value := httperr.New(failure.code, message)
	if failure.upstreamContext {
		value = value.WithUpstreamCode(failure.upstreamCode)
	}
	if failure.upstreamContext && failure.diagnostic != "" {
		value = value.WithDiag(failure.diagnostic)
	}
	return value
}

func statusForCode(code string) int {
	switch code {
	case httperr.CodeInvalidRequest, httperr.CodeContentTooShort:
		return http.StatusBadRequest
	case httperr.CodeUnauthorized:
		return http.StatusUnauthorized
	case httperr.CodeDiscordAccessFrozen, httperr.CodeForbidden, httperr.CodeElevationRequired, httperr.CodeInsufficientCredits,
		httperr.CodeFeatureDisabled, httperr.CodeCharitySuspended, httperr.CodeCheckinCapReached:
		return http.StatusForbidden
	case httperr.CodeNotFound:
		return http.StatusNotFound
	case httperr.CodeConflict, httperr.CodeAlreadyCheckedIn, httperr.CodeDebugLiveCancelled:
		return http.StatusConflict
	case httperr.CodeMethodNotAllowed:
		return http.StatusMethodNotAllowed
	case httperr.CodeRateLimited:
		return http.StatusTooManyRequests
	case httperr.CodePayloadTooLarge:
		return http.StatusRequestEntityTooLarge
	case httperr.CodeUpstream:
		return http.StatusBadGateway
	case httperr.CodeDiscordAccessUnavailable, httperr.CodeUnboundModel, httperr.CodeMaintenance, httperr.CodeServiceUnavailable:
		return http.StatusServiceUnavailable
	case httperr.CodeResourceLimitExceeded, httperr.CodeDebugDryRunIntercepted, httperr.CodeDebugLiveResultCaptured:
		return http.StatusUnprocessableEntity
	case httperr.CodeResourceLocked:
		return http.StatusLocked
	default:
		return http.StatusInternalServerError
	}
}

func modelListWithinLimit(value ModelList) bool {
	encoded, err := json.Marshal(value)
	return err == nil && len(encoded) <= MaxModelListBytes
}

func writeModelList(writer http.ResponseWriter, value ModelList) {
	if writer == nil {
		return
	}
	encoded, err := json.Marshal(value)
	if err != nil || len(encoded) > MaxModelListBytes {
		writeFailure(writer, platformFailure(httperr.CodeResourceLimitExceeded, "resource limit exceeded"))
		return
	}
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.Header().Set("Cache-Control", "no-store")
	writer.WriteHeader(http.StatusOK)
	_, _ = writer.Write(encoded)
}

func admissionFailure(code string, cause requestattempt.AdmissionCause) wireFailure {
	field := "model"
	switch cause {
	case requestattempt.AdmissionLedgerBusy, requestattempt.AdmissionLedgerSpace, requestattempt.AdmissionQuotaStore, requestattempt.AdmissionRouting:
		field = "request"
	}
	return rejectionFailure(code, string(cause), field, string(cause))
}

func rejectionFailure(code, message, field, reason string) wireFailure {
	failure := platformFailure(code, message)
	failure.detail = requestattempt.NewDetail(field, reason)
	return failure
}
