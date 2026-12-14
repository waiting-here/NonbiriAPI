package resources

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDefaultDiscoveryAddressOverflowIsInvalidRequest(t *testing.T) {
	address := "https://example.com/" + strings.Repeat("x", 4096-len("https://example.com/"))
	err := initializeKeySourceTx(t.Context(), nil, 1, 1, 1, 1, Endpoint{ConnectorType: "openai-compatible", BaseURL: address}, nil, 0)
	if !errors.Is(err, ErrDiscoveryURLTooLong) {
		t.Fatal("overflow reached storage", err)
	}
	response := httptest.NewRecorder()
	writeResourceError(response, err)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "invalid_request") || !strings.Contains(response.Body.String(), "4096") {
		t.Fatal(response.Code, response.Body.String())
	}
}

func TestDiscoverySourceChecksCanonicalBytes(t *testing.T) {
	canonical := "https://example.com/" + strings.Repeat("%E4%B8%AD", 500)
	err := insertSourceRevisionTx(t.Context(), nil, 1, 1, 1, 1, 1, 1, canonical, "openai", 0)
	if !errors.Is(err, ErrDiscoveryURLTooLong) {
		t.Fatal("escaped discovery address should report its length", err)
	}
}
