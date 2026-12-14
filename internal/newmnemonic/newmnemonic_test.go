package newmnemonic

import (
	"bytes"
	"crypto/rand"
	"strings"
	"testing"

	"github.com/wanchain/pure-pq-wallet/bip39"
)

func TestConfirm(t *testing.T) {
	m, err := bip39.Generate(24, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	words := strings.Fields(m)
	// A fixed "random" source makes the two positions predictable.
	seed := bytes.Repeat([]byte{7}, 64)
	a, b := pick(24, bytes.NewReader(seed))
	if a == b {
		t.Fatal("same position twice")
	}
	var out bytes.Buffer
	in := "\n" + strings.ToUpper(words[a]) + "\n " + words[b] + " \n"
	if err := Confirm(strings.NewReader(in), &out, m, bytes.NewReader(seed)); err != nil {
		t.Fatal(err, out.String())
	}
	for i, w := range words {
		if !strings.Contains(out.String(), w) {
			t.Fatalf("word %d not shown", i+1)
		}
	}
	if !strings.Contains(out.String(), clearScreen) {
		t.Fatal("screen not cleared")
	}
	wrong := "\n" + words[a] + "\nnotaword\n"
	if err := Confirm(strings.NewReader(wrong), &out, m, bytes.NewReader(seed)); err != ErrNotConfirmed {
		t.Fatalf("wrong word: %v", err)
	}
}

func TestGetFlags(t *testing.T) {
	if _, err := Get("x", true, 24); err == nil {
		t.Fatal("both accepted")
	}
	if _, err := Get("", false, 24); err == nil {
		t.Fatal("neither accepted")
	}
}

func TestGenerate(t *testing.T) {
	for _, n := range []int{12, 15, 18, 21, 24} {
		m, err := bip39.Generate(n, rand.Reader)
		if err != nil || len(strings.Fields(m)) != n || !bip39.Valid(m) {
			t.Fatalf("%d: %q %v", n, m, err)
		}
	}
	if _, err := bip39.Generate(13, rand.Reader); err == nil {
		t.Fatal("13 words accepted")
	}
}
