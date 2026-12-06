package bip39

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/crc32"
	"os"
	"testing"
)

// The official english.txt has CRC32 c1dbd296.
func TestWordlistChecksum(t *testing.T) {
	if got := crc32.ChecksumIEEE([]byte(englishTxt)); got != 0xc1dbd296 {
		t.Fatalf("english.txt crc32 = %08x, want c1dbd296", got)
	}
}

type vector struct {
	Entropy    string `json:"entropy"`
	Mnemonic   string `json:"mnemonic"`
	Passphrase string `json:"passphrase"`
	Seed       string `json:"seed"`
}

// testdata/vectors.json are the official BIP39 English vectors (trezor/python-mnemonic).
func TestOfficialVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vs []vector
	if err := json.Unmarshal(raw, &vs); err != nil {
		t.Fatal(err)
	}
	if len(vs) < 24 {
		t.Fatalf("only %d vectors", len(vs))
	}
	for i, v := range vs {
		ent, _ := hex.DecodeString(v.Entropy)
		m, err := NewMnemonic(ent)
		if err != nil || m != v.Mnemonic {
			t.Fatalf("#%d NewMnemonic = %q, %v", i, m, err)
		}
		back, err := EntropyFromMnemonic(v.Mnemonic)
		if err != nil || !bytes.Equal(back, ent) {
			t.Fatalf("#%d EntropyFromMnemonic = %x, %v", i, back, err)
		}
		if got := hex.EncodeToString(Seed(v.Mnemonic, v.Passphrase)); got != v.Seed {
			t.Fatalf("#%d seed = %s", i, got)
		}
	}
}

func TestInvalid(t *testing.T) {
	cases := []struct {
		m   string
		err error
	}{
		{"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon", ErrInvalidChecks},
		{"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon", ErrWordCount},
		{"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abouts", ErrUnknownWord},
		{"abandon  abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", ErrWordCount},
	}
	for _, c := range cases {
		if _, err := EntropyFromMnemonic(c.m); !errors.Is(err, c.err) {
			t.Errorf("%q: err = %v, want %v", c.m, err, c.err)
		}
	}
	if _, err := NewMnemonic(make([]byte, 15)); err != ErrEntropySize {
		t.Errorf("15-byte entropy: %v", err)
	}
}

func TestNormalize(t *testing.T) {
	in := "  Abandon abandon\tabandon abandon abandon abandon abandon abandon abandon abandon abandon ABOUT \n"
	want := "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	if got := Normalize(in); got != want || !Valid(got) {
		t.Fatalf("Normalize = %q", got)
	}
}

// NFKD: composed and decomposed passphrases must give the same seed.
func TestPassphraseNFKD(t *testing.T) {
	m := "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	a := Seed(m, "pässwörd")
	b := Seed(m, "pässwörd")
	if !bytes.Equal(a, b) {
		t.Fatal("NFKD normalization not applied to passphrase")
	}
}
