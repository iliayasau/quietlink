package app

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHeadDoesNotStartOrConsumeLogin(t *testing.T) {
	s := testServer()
	head := func(path string, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodHead, path, nil)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	t.Run("start", func(t *testing.T) {
		w := head("/auth/login", nil)
		if w.Code != http.StatusMethodNotAllowed || len(s.transactions) != 0 || len(s.loginLimits) != 0 || len(w.Result().Cookies()) != 0 {
			t.Fatalf("HEAD login changed state: status=%d transactions=%d limits=%d cookies=%d", w.Code, len(s.transactions), len(s.loginLimits), len(w.Result().Cookies()))
		}
	})
	t.Run("callback", func(t *testing.T) {
		w := request(s, nil, http.MethodGet, "/auth/login", nil)
		if w.Code != http.StatusFound || len(w.Result().Cookies()) != 1 {
			t.Fatal("GET login did not issue a transaction")
		}
		cookie := w.Result().Cookies()[0]
		before := s.transactions[cookie.Value]
		w = head("/auth/callback", cookie)
		if w.Code != http.StatusMethodNotAllowed || s.transactions[cookie.Value] != before || len(w.Result().Cookies()) != 0 {
			t.Fatalf("HEAD callback modified live transaction: status=%d cookies=%d", w.Code, len(w.Result().Cookies()))
		}
	})
}
