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
