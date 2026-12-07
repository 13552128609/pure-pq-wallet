package pqhd

import (
	"encoding/hex"
	"testing"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
)

// Worked example of SLIP-0021 (seed of "all all all all all all all all all all all all").
func TestSLIP21Vectors(t *testing.T) {
	const mnemonic = "all all all all all all all all all all all all"
	seed := bip39.Seed(mnemonic, "")
	if hex.EncodeToString(seed) != "c76c4ac4f4e4a00d6b274d5c39c700bb4a7ddc04fbc6f78e85ca75007b5b495f74a9043eeb77bdd53aa6fc3a0e31462270316fa04b8c19114c8798706cd02ac8" {
		t.Fatalf("bip39 seed %x", seed)
	}
	cases := []struct {
		labels []string
		key    string
	}{
		{nil, "dbf12b44133eaab506a740f6565cc117228cbf1dd70635cfa8ddfdc9af734756"},
		{[]string{"SLIP-0021"}, "1d065e3ac1bbe5c7fad32cf2305f7d709dc070d672044a19e610c77cdf33de0d"},
		{[]string{"SLIP-0021", "Master encryption key"}, "ea163130e35bbafdf5ddee97a17b39cef2be4b4f390180d65b54cf05c6a82fde"},
		{[]string{"SLIP-0021", "Authentication key"}, "47194e938ab24cc82bfa25f6486ed54bebe79c40ae2a5a32ea6db294d81861a6"},
	}
	for _, c := range cases {
		k := SLIP21Key(seed, c.labels...)
		if hex.EncodeToString(k[:]) != c.key {
			t.Errorf("Key(m/%v) = %x, want %s", c.labels, k, c.key)
		}
	}
}

// The Ledger profile yields valid, distinct accounts (128f, the only parameter
// set that could be fast enough on a secure element).
func TestLedgerProfile(t *testing.T) {
	seed := bip39.Seed("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", "")
	ls := LedgerSeed(seed)
	k, err := DeriveAccount(ls, 7777, pq.AlgSLHDSASHAKE128f, 0)
	if err != nil {
		t.Fatal(err)
	}
	d, _ := DeriveAccount(seed, 7777, pq.AlgSLHDSASHAKE128f, 0)
	if k.Address() == d.Address() {
		t.Fatal("Ledger profile must not equal the default profile")
	}
	t.Logf("Ledger profile m/5051'/7777'/2'/0' of 'abandon…about': %s (LedgerSeed %x)", k.Address().Hex(), ls)
}
