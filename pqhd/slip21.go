package pqhd

import (
	"crypto/hmac"
	"crypto/sha512"
)

// SLIP-0021 symmetric key derivation (https://github.com/satoshilabs/slips/blob/master/slip-0021.md):
//
//	m                = HMAC-SHA512(key = "Symmetric key seed", msg = seed)
//	ChildNode(N, l)  = HMAC-SHA512(key = N[0:32], msg = 0x00 || l)
//	Key(N)           = N[32:64]

// SLIP21Key returns Key(m/labels[0]/labels[1]/...) for a BIP39 seed.
func SLIP21Key(seed []byte, labels ...string) [32]byte {
	mac := hmac.New(sha512.New, []byte("Symmetric key seed"))
	mac.Write(seed)
	node := mac.Sum(nil)
	for _, l := range labels {
		mac = hmac.New(sha512.New, node[:32])
		mac.Write([]byte{0})
		mac.Write([]byte(l))
		next := mac.Sum(nil)
		clear(node)
		node = next
	}
	var k [32]byte
	copy(k[:], node[32:])
	clear(node)
	return k
}

// LedgerLabel is the SLIP-21 label of the PQHD Ledger profile.
const LedgerLabel = "PQCHAIN/HD/v1"

// LedgerSeed is the PQHD input seed of the Ledger profile (docs/m7-ledger.md).
//
// Ledger apps cannot read the BIP39 seed; the OS only derives nodes for them,
// and SLIP-21 at one level (m/"label") is the documented symmetric option. A
// Ledger app therefore runs PQHD v1 on LedgerSeed(seed) instead of seed. The
// software wallet can compute the same value from the BIP39 seed, so a Ledger
// account and a "Ledger profile" software account of the same mnemonic match.
// Note: these accounts differ from the default PQHD v1 accounts.
func LedgerSeed(bip39Seed []byte) []byte {
	k := SLIP21Key(bip39Seed, LedgerLabel)
	return k[:]
}
