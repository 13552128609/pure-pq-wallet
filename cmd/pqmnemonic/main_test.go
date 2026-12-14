package main

import (
	"strings"
	"testing"

	"github.com/wanchain/pure-pq-wallet/bip39"
)

func TestGenerate(t *testing.T) {
	for _, n := range []int{12, 15, 18, 21, 24} {
		a, err := generate(n)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := generate(n)
		if len(strings.Fields(a)) != n || !bip39.Valid(a) || a == b {
			t.Fatalf("%d words: %q / %q", n, a, b)
		}
	}
	for _, n := range []int{0, 11, 13, 27} {
		if _, err := generate(n); err == nil {
			t.Fatalf("%d words accepted", n)
		}
	}
}
