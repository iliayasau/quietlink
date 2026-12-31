package app

import "testing"

func TestConfigRejectsEmptyQueryAndFragmentDelimiters(t *testing.T) {
	valid := Config{Origin: "https://quiet.example", Issuer: "https://issuer.example", ClientID: "client"}
	if err := valid.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, delimiter := range []string{"?", "#"} {
		t.Run("origin"+delimiter, func(t *testing.T) {
			cfg := valid
			cfg.Origin += delimiter
			if cfg.Validate() == nil {
				t.Fatal("accepted origin with query or fragment delimiter")
			}
		})
		t.Run("issuer"+delimiter, func(t *testing.T) {
			cfg := valid
			cfg.Issuer += delimiter
			if cfg.Validate() == nil {
				t.Fatal("accepted issuer with query or fragment delimiter")
			}
		})
	}
}

func TestConfigRequiresBrowserSerializedOrigin(t *testing.T) {
	for _, origin := range []string{
		"https://quiet.example:443",
		"https://quiet.example:0443",
		"https://quiet.example:08443",
		"https://quiet.example:",
		"https://:8443",
		"https://quiet.example:65536",
		"https://QUIET.example",
		"HTTPS://quiet.example",
		"http://localhost:80",
	} {
		t.Run(origin, func(t *testing.T) {
			cfg := Config{Origin: origin, Issuer: "https://issuer.example", ClientID: "client", Development: true}
			if cfg.Validate() == nil {
				t.Fatal("accepted a noncanonical origin that differs from the browser Origin header")
			}
		})
	}
	for _, origin := range []string{"https://quiet.example", "https://quiet.example:8443", "http://localhost", "http://localhost:8080", "http://[::1]:8080"} {
		t.Run(origin, func(t *testing.T) {
			cfg := Config{Origin: origin, Issuer: "https://issuer.example", ClientID: "client", Development: true}
			if err := cfg.Validate(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
