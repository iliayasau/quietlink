package app

import (
	"context"
	"github.com/coder/websocket"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMutationRejectsAmbiguousSecurityHeaders(t *testing.T) {
	for _, variant := range []string{"duplicate-origin", "identical-origin", "duplicate-csrf", "identical-csrf", "valid"} {
		t.Run(variant, func(t *testing.T) {
			s := testServer()
			ss := s.testUser("host")
			r := httptest.NewRequest(http.MethodPost, "/api/rooms", nil)
			r.AddCookie(&http.Cookie{Name: "ql_session", Value: ss.ID})
			r.Header.Set("Origin", s.cfg.Origin)
			r.Header.Set("X-CSRF-Token", ss.CSRF)
			switch variant {
			case "duplicate-origin":
				r.Header.Add("Origin", "https://foreign.invalid")
			case "identical-origin":
				r.Header.Add("Origin", s.cfg.Origin)
			case "duplicate-csrf":
				r.Header.Add("X-CSRF-Token", "different")
			case "identical-csrf":
				r.Header.Add("X-CSRF-Token", ss.CSRF)
			}
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, r)
			want, rooms := 403, 0
			if variant == "valid" {
				want, rooms = 201, 1
			}
			if w.Code != want || len(s.rooms) != rooms {
				t.Fatalf("status = %d, rooms = %d; want %d, %d", w.Code, len(s.rooms), want, rooms)
			}
		})
	}
}

func TestSignalRejectsAmbiguousOrigin(t *testing.T) {
	s := testServer()
	host := s.testUser("host")
	id, _ := create(t, s, host)
	server := httptest.NewUnstartedServer(s.Handler())
	s.cfg.Origin = "http://" + server.Listener.Addr().String()
	server.Start()
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, origins := range [][]string{{server.URL, "https://foreign.invalid"}, {server.URL, server.URL}, {server.URL}} {
		c, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/api/rooms/"+id+"/signal", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": origins, "Cookie": {"ql_session=" + host.ID}}})
		if len(origins) == 1 {
			if err != nil {
				t.Fatal(err)
			}
			defer c.CloseNow()
			continue
		}
		if err == nil {
			c.CloseNow()
			t.Errorf("ambiguous origin was accepted: %v", origins)
			return
		}
		if resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected forbidden response, got %v", err)
		}
	}
}
