package pqhd

import (
	"encoding/hex"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
)

// Vector is one PQHD v1 test vector (all byte fields are lowercase hex).
type Vector struct {
	Name       string   `json:"name"`
	Mnemonic   string   `json:"mnemonic"`
	Passphrase string   `json:"passphrase"`
	ChainID    uint64   `json:"chainId"`
	Alg        uint8    `json:"alg"`
	Account    uint32   `json:"account"`
	Path       string   `json:"path"`
	Seed       string   `json:"seed"`       // BIP39 seed, 64 B
	Master     string   `json:"master"`     // 64 B
	Nodes      []string `json:"nodes"`      // node after each path level, 64 B each
	Leaf       string   `json:"leaf"`       // 32 B, input to pq.KeyFromSeed
	KeygenSeed string   `json:"keygenSeed"` // SK.seed || SK.prf || PK.seed, 3n B
	PublicKey  string   `json:"publicKey"`  // PK.seed || PK.root
	Address    string   `json:"address"`    // 0x + 40 lowercase hex
}

// VectorInput is the input half of a Vector.
type VectorInput struct {
	Name, Mnemonic, Passphrase string
	ChainID                    uint64
	Alg                        pq.Alg
	Account                    uint32
}

// MakeVector computes every field of a vector from its inputs.
func MakeVector(in VectorInput) (Vector, error) {
	v := Vector{Name: in.Name, Mnemonic: in.Mnemonic, Passphrase: in.Passphrase,
		ChainID: in.ChainID, Alg: uint8(in.Alg), Account: in.Account}
	p, err := AccountPath(in.ChainID, in.Alg, in.Account)
	if err != nil {
		return v, err
	}
	v.Path = p.String()
	seed, err := SeedFromMnemonic(in.Mnemonic, in.Passphrase)
	if err != nil {
		return v, err
	}
	v.Seed = hex.EncodeToString(seed)
	n, err := Master(seed)
	if err != nil {
		return v, err
	}
	v.Master = hex.EncodeToString(n[:])
	for _, i := range p {
		if n, err = n.Child(i); err != nil {
			return v, err
		}
		v.Nodes = append(v.Nodes, hex.EncodeToString(n[:]))
	}
	leaf := n.Leaf()
	v.Leaf = hex.EncodeToString(leaf[:])
	v.KeygenSeed = hex.EncodeToString(KeygenSeed(in.Alg, leaf[:]))
	k, err := DeriveKey(seed, p)
	if err != nil {
		return v, err
	}
	pub := k.Public()
	v.PublicKey = hex.EncodeToString(pub.Bytes)
	v.Address = strings.ToLower(k.Address().Hex())
	return v, nil
}

// KeygenSeed reproduces the bytes pq.KeyFromSeed feeds to FIPS 205
// slh_keygen_internal: the first 3n bytes of
// SHAKE256("PQCHAIN/KEYGEN/v1" || alg || leaf), split as SK.seed, SK.prf, PK.seed.
// n = 16 for both 128s and 128f. Hardware signers use it to check their keygen.
func KeygenSeed(alg pq.Alg, leaf []byte) []byte {
	return keygenStream(alg, leaf, 48)
}

// Vectors are the published PQHD v1 vector inputs; testdata/pqhd-v1.json holds their outputs.
var Vectors = []VectorInput{
	{"abandon-128s-acct0", mAbandon, "", 7777, pq.AlgSLHDSASHAKE128s, 0},
	{"abandon-128s-acct1", mAbandon, "", 7777, pq.AlgSLHDSASHAKE128s, 1},
	{"abandon-128s-acct2", mAbandon, "", 7777, pq.AlgSLHDSASHAKE128s, 2},
	{"abandon-128s-acct-max", mAbandon, "", 7777, pq.AlgSLHDSASHAKE128s, Hardened - 1},
	{"abandon-128f-acct0", mAbandon, "", 7777, pq.AlgSLHDSASHAKE128f, 0},
	{"abandon-128s-chain1", mAbandon, "", 1, pq.AlgSLHDSASHAKE128s, 0},
	{"abandon-128s-chain-max", mAbandon, "", uint64(Hardened - 1), pq.AlgSLHDSASHAKE128s, 0},
	{"abandon-128s-pass-TREZOR", mAbandon, "TREZOR", 7777, pq.AlgSLHDSASHAKE128s, 0},
	{"abandon-128s-pass-nfc", mAbandon, "pässwörd", 7777, pq.AlgSLHDSASHAKE128s, 0},
	{"abandon-128s-pass-nfd", mAbandon, "pässwörd", 7777, pq.AlgSLHDSASHAKE128s, 0},
	{"legal-128f-acct5", mLegal, "", 7777, pq.AlgSLHDSASHAKE128f, 5},
	{"zoo24-128s-acct0", mZoo24, "", 7777, pq.AlgSLHDSASHAKE128s, 0},
	{"zoo24-128s-acct3-pass", mZoo24, "correct horse battery staple", 7777, pq.AlgSLHDSASHAKE128s, 3},
}

// Mnemonics from the official BIP39 vectors.
const (
	mAbandon = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	mLegal   = "legal winner thank year wave sausage worth useful legal winner thank yellow"
	mZoo24   = "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote"
)
