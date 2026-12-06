package pqmsg

import (
	"encoding/hex"
	"testing"
)

// Fixed vector, cross-checked with ethers: keccak256(toUtf8Bytes("\\x19PQ-Chain Signed Message:\\n5hello")).
func TestHashTextVector(t *testing.T) {
	h := HashText([]byte("hello"))
	const want = "76693147076501cbf8220c23a3d2cd5e983595a3c680382f011dafc2d5f4018a"
	if got := hex.EncodeToString(h[:]); got != want {
		t.Logf("HashText(hello) = %s", got)
		t.Fatalf("vector changed")
	}
}

func TestPrecompileInput(t *testing.T) {
	var m [32]byte
	m[0] = 7
	in := PrecompileInput(1, m, []byte{0xaa, 0xbb}, []byte{0xcc})
	if hex.EncodeToString(in) != "01"+"07"+"00000000000000000000000000000000000000000000000000000000000000"+"aabb"+"cc" {
		t.Fatalf("%x", in)
	}
}
