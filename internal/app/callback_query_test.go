package app

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestCallbackRejectsAmbiguousOrMalformedQuery(t *testing.T) {
	var exchanges atomic.Int32
	tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		exchanges.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
	}))
	defer tokenServer.Close()

	for _, query := range []string{
		"state=expected&state=other&code=valid",
		"state=expected&code=valid&code=other",
		"state=expected&code=valid&ignored=%zz",
		"state=expected&code=valid&ignored=x;y",
		"state=expected&code=valid&error=access_denied",
	} {
		t.Run(query, func(t *testing.T) {
			s := testServer()
			s.oauth.Endpoint.TokenURL = tokenServer.URL
			s.httpClient = tokenServer.Client()
			s.transactions["login"] = transaction{State: "expected", Expires: s.now().Add(time.Minute)}
			r := httptest.NewRequest("GET", "/auth/callback?"+query, nil)
			r.AddCookie(&http.Cookie{Name: "ql_login", Value: "login"})
			w := httptest.NewRecorder()
			before := exchanges.Load()
			s.Handler().ServeHTTP(w, r)
			if w.Code != http.StatusBadRequest || exchanges.Load() != before {
				t.Fatalf("malformed response reached token exchange: status=%d exchanges=%d", w.Code, exchanges.Load()-before)
			}
			if len(s.transactions) != 0 {
				t.Fatal("callback did not consume the transaction")
			}
		})
	}

	t.Run("valid query reaches token exchange", func(t *testing.T) {
		s := testServer()
		s.oauth.Endpoint.TokenURL = tokenServer.URL
		s.httpClient = tokenServer.Client()
		s.transactions["login"] = transaction{State: "expected", Expires: s.now().Add(time.Minute)}
		r := httptest.NewRequest("GET", "/auth/callback?state=expected&code=valid&session_state=provider-extension", nil)
		r.AddCookie(&http.Cookie{Name: "ql_login", Value: "login"})
		w := httptest.NewRecorder()
		before := exchanges.Load()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusUnauthorized || exchanges.Load() <= before {
			t.Fatalf("valid response did not reach token exchange: status=%d exchanges=%d", w.Code, exchanges.Load()-before)
		}
	})
}
