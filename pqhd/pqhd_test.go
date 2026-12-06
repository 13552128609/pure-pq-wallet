package pqhd

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
)

func loadVectors(t *testing.T) []Vector {
	t.Helper()
	raw, err := os.ReadFile("testdata/pqhd-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var vs []Vector
	if err := json.Unmarshal(raw, &vs); err != nil {
		t.Fatal(err)
	}
	return vs
}

// The published vectors must match what the code computes today, field by field.
func TestVectors(t *testing.T) {
	vs := loadVectors(t)
	if len(vs) < 10 || len(vs) != len(Vectors) {
		t.Fatalf("have %d published vectors, %d inputs", len(vs), len(Vectors))
	}
	for i, in := range Vectors {
		got, err := MakeVector(in)
		if err != nil {
			t.Fatalf("%s: %v", in.Name, err)
		}
		if !reflect.DeepEqual(got, vs[i]) {
			t.Errorf("%s: computed vector differs from testdata\n got  %+v\n want %+v", in.Name, got, vs[i])
		}
	}
}

// Structural checks that do not trust MakeVector.
func TestVectorConsistency(t *testing.T) {
	for _, v := range loadVectors(t) {
		pub, _ := hex.DecodeString(v.PublicKey)
		kg, _ := hex.DecodeString(v.KeygenSeed)
		if len(pub) != 32 || len(kg) != 48 {
			t.Fatalf("%s: sizes pub=%d keygen=%d", v.Name, len(pub), len(kg))
		}
		// FIPS 205: PK = PK.seed || PK.root, and PK.seed is the third n-byte block.
		if !bytes.Equal(pub[:16], kg[32:48]) {
			t.Errorf("%s: PK.seed mismatch", v.Name)
		}
		addr := pq.AddressOf(pq.Alg(v.Alg), pub)
		if got := "0x" + hex.EncodeToString(addr[:]); got != v.Address {
			t.Errorf("%s: address %s != %s", v.Name, got, v.Address)
		}
		p, err := ParsePath(v.Path)
		if err != nil || p.String() != v.Path {
			t.Errorf("%s: path round trip %v", v.Name, err)
		}
		if len(v.Nodes) != 4 || v.Nodes[3] == v.Master {
			t.Errorf("%s: nodes", v.Name)
		}
	}
}

func TestNFKDVectorsAgree(t *testing.T) {
	byName := map[string]Vector{}
	for _, v := range loadVectors(t) {
		byName[v.Name] = v
	}
	a, b := byName["abandon-128s-pass-nfc"], byName["abandon-128s-pass-nfd"]
	if a.Address == "" || a.Address != b.Address || a.Seed != b.Seed {
		t.Fatal("composed and decomposed passphrases must derive the same account")
	}
}

// A derived key must sign and verify, and differ across accounts, algs and chains.
func TestDerivedKeysSign(t *testing.T) {
	seed, err := SeedFromMnemonic(mAbandon, "")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, c := range []struct {
		chain uint64
		alg   pq.Alg
		acct  uint32
	}{{7777, pq.AlgSLHDSASHAKE128f, 0}, {7777, pq.AlgSLHDSASHAKE128f, 1}, {7778, pq.AlgSLHDSASHAKE128f, 0}} {
		k, err := DeriveAccount(seed, c.chain, c.alg, c.acct)
		if err != nil {
			t.Fatal(err)
		}
		a := k.Address().Hex()
		if seen[a] {
			t.Fatalf("duplicate address %s", a)
		}
		seen[a] = true
		msg := []byte("pqhd")
		sig, err := k.Sign("PQCHAIN/TEST", msg)
		if err != nil || !pq.Verify(k.Public(), "PQCHAIN/TEST", msg, sig) {
			t.Fatalf("sign/verify failed: %v", err)
		}
	}
}

func TestPathErrors(t *testing.T) {
	bad := []string{
		"", "m", "x/5051'", "m/5051", "m/5051'/7777'/1'/0", "m/5051'/-1'",
		"m/5051'/2147483648'", "m/5051'/01'", "m/5051'//1'", "m/5051''",
	}
	for _, s := range bad {
		if _, err := ParsePath(s); err == nil {
			t.Errorf("ParsePath(%q) accepted", s)
		}
	}
	if p, err := ParsePath("m/5051h/7777h/1h/0h"); err != nil || p.String() != "m/5051'/7777'/1'/0'" {
		t.Errorf("h notation: %v %v", p, err)
	}
	seed := make([]byte, 64)
	for _, p := range []Path{
		{44, 7777, 1, 0},          // wrong purpose
		{Purpose, 7777, 3, 0},     // unknown alg
		{Purpose, 7777, 1},        // too short
		{Purpose, 7777, 1, 0, 0},  // too long
		{Purpose, 7777, 257, 0},   // alg > 255 must not wrap to 1
		{Purpose, Hardened, 1, 0}, // index out of range
	} {
		if _, err := DeriveKey(seed, p); err == nil {
			t.Errorf("DeriveKey(%v) accepted", p)
		}
	}
	if _, err := AccountPath(uint64(Hardened), pq.AlgSLHDSASHAKE128s, 0); !errors.Is(err, ErrIndexRange) {
		t.Errorf("chainId 2^31: %v", err)
	}
	if _, err := AccountPath(7777, pq.AlgSLHDSASHAKE128s, Hardened); !errors.Is(err, ErrIndexRange) {
		t.Errorf("account 2^31: %v", err)
	}
	if _, err := Master(make([]byte, 31)); err != ErrSeedTooShort {
		t.Errorf("short seed: %v", err)
	}
	if _, err := SeedFromMnemonic("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon", ""); !errors.Is(err, ErrMnemonic) {
		t.Errorf("bad checksum: %v", err)
	}
}

// Messy user input normalizes to the same seed.
func TestSeedFromMnemonicNormalizes(t *testing.T) {
	a, _ := SeedFromMnemonic(mAbandon, "")
	b, err := SeedFromMnemonic("  ABANDON abandon abandon abandon abandon abandon\nabandon abandon abandon abandon abandon About ", "")
	if err != nil || !bytes.Equal(a, b) {
		t.Fatalf("normalization: %v", err)
	}
}

func TestWipe(t *testing.T) {
	n, _ := Master(make([]byte, 64))
	n.Wipe()
	if n != (Node{}) {
		t.Fatal("Wipe left data")
	}
}
