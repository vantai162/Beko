package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealthReturnsBootIDAndVersionAsCamelCaseJSON(t *testing.T) {
	want := Health{BootID: "boot-1", Version: "v-test"}
	rec := httptest.NewRecorder()

	NewHandler(want).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/health", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["bootId"] != want.BootID || got["version"] != want.Version {
		t.Fatalf("body = %v, want bootId %q version %q", got, want.BootID, want.Version)
	}
}
