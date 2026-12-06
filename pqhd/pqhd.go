// Package pqhd implements PQHD v1: deterministic derivation of many
// SLH-DSA accounts from one BIP39 seed (spec: docs/pqhd-v1.md).
//
// SLH-DSA has no algebraic structure, so there is no public derivation
// (no xpub): every level is hardened and computed with SHAKE256 only.
//
//	master  = SHAKE256("PQCHAIN/HD/v1/master" || seed)[:64]
//	child   = SHAKE256("PQCHAIN/HD/v1/child"  || parent || be32(i | 0x80000000))[:64]
//	leaf    = SHAKE256("PQCHAIN/HD/v1/leaf"   || node)[:32]
//	key     = pq.KeyFromSeed(alg, leaf)
//	path    = m / 5051' / chainId' / alg' / account'
package pqhd

import (
	"crypto/sha3"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
)

const (
	// Purpose is the first path level. 5051 (decimal) echoes the ASCII hex
	// codes of "PQ" (0x50 0x51) and keeps PQHD paths apart from BIP44's 44'.
	Purpose uint32 = 5051
	// Hardened is OR-ed into every index before hashing.
	Hardened uint32 = 0x80000000
	// NodeSize is the size of a derivation node in bytes.
	NodeSize = 64
	// LeafSize is the size of the seed handed to pq.KeyFromSeed.
	LeafSize = 32
	// MinSeedSize is the shortest accepted master seed.
	MinSeedSize = 32

	domainMaster = "PQCHAIN/HD/v1/master"
	domainChild  = "PQCHAIN/HD/v1/child"
	domainLeaf   = "PQCHAIN/HD/v1/leaf"
)

var (
	ErrSeedTooShort = errors.New("pqhd: seed must be at least 32 bytes")
	ErrIndexRange   = errors.New("pqhd: index must be < 2^31")
	ErrPath         = errors.New("pqhd: invalid path")
	ErrMnemonic     = errors.New("pqhd: invalid mnemonic")
)

// Node is one derivation node. It is secret: call Wipe when done.
type Node [NodeSize]byte

// Wipe zeroes the node.
func (n *Node) Wipe() { clear(n[:]) }

// Master derives the root node from a seed (normally the 64-byte BIP39 seed).
func Master(seed []byte) (Node, error) {
	var n Node
	if len(seed) < MinSeedSize {
		return n, ErrSeedTooShort
	}
	h := sha3.NewSHAKE256()
	h.Write([]byte(domainMaster))
	h.Write(seed)
	h.Read(n[:])
	return n, nil
}

// Child derives the hardened child i (0 <= i < 2^31) of n.
func (n *Node) Child(i uint32) (Node, error) {
	var c Node
	if i >= Hardened {
		return c, ErrIndexRange
	}
	j := i | Hardened
	h := sha3.NewSHAKE256()
	h.Write([]byte(domainChild))
	h.Write(n[:])
	h.Write([]byte{byte(j >> 24), byte(j >> 16), byte(j >> 8), byte(j)})
	h.Read(c[:])
	return c, nil
}

// Leaf returns the 32-byte key seed for pq.KeyFromSeed.
func (n *Node) Leaf() [LeafSize]byte {
	var l [LeafSize]byte
	h := sha3.NewSHAKE256()
	h.Write([]byte(domainLeaf))
	h.Write(n[:])
	h.Read(l[:])
	return l
}

// Path is a list of indices without the hardened bit; every level is hardened.
type Path []uint32

// AccountPath returns m/5051'/chainId'/alg'/account'.
func AccountPath(chainID uint64, alg pq.Alg, account uint32) (Path, error) {
	if !alg.Valid() {
		return nil, fmt.Errorf("%w: unknown alg %d", ErrPath, uint8(alg))
	}
	if chainID >= uint64(Hardened) {
		return nil, fmt.Errorf("%w: chainId %d", ErrIndexRange, chainID)
	}
	if account >= Hardened {
		return nil, fmt.Errorf("%w: account %d", ErrIndexRange, account)
	}
	return Path{Purpose, uint32(chainID), uint32(alg), account}, nil
}

// String renders the path as m/a'/b'/...
func (p Path) String() string {
	var b strings.Builder
	b.WriteString("m")
	for _, i := range p {
		b.WriteString("/")
		b.WriteString(strconv.FormatUint(uint64(i), 10))
		b.WriteString("'")
	}
	return b.String()
}

// ParsePath parses "m/5051'/7777'/1'/0'". Every level must be hardened
// (marked with ' or h) and below 2^31.
func ParsePath(s string) (Path, error) {
	parts := strings.Split(s, "/")
	if len(parts) < 2 || parts[0] != "m" {
		return nil, fmt.Errorf("%w: %q", ErrPath, s)
	}
	p := make(Path, 0, len(parts)-1)
	for _, part := range parts[1:] {
		num, ok := strings.CutSuffix(part, "'")
		if !ok {
			num, ok = strings.CutSuffix(part, "h")
		}
		if !ok {
			return nil, fmt.Errorf("%w: level %q is not hardened", ErrPath, part)
		}
		if num == "" || (len(num) > 1 && num[0] == '0') {
			return nil, fmt.Errorf("%w: level %q", ErrPath, part)
		}
		v, err := strconv.ParseUint(num, 10, 32)
		if err != nil || uint32(v) >= Hardened {
			return nil, fmt.Errorf("%w: level %q", ErrIndexRange, part)
		}
		p = append(p, uint32(v))
	}
	return p, nil
}

// Validate checks that p is a PQHD v1 account path and returns its alg.
func (p Path) Validate() (pq.Alg, error) {
	if len(p) != 4 || p[0] != Purpose {
		return pq.AlgInvalid, fmt.Errorf("%w: want m/%d'/chainId'/alg'/account', got %s", ErrPath, Purpose, p)
	}
	if p[2] > 255 || !pq.Alg(p[2]).Valid() {
		return pq.AlgInvalid, fmt.Errorf("%w: unknown alg %d", ErrPath, p[2])
	}
	for _, i := range p {
		if i >= Hardened {
			return pq.AlgInvalid, ErrIndexRange
		}
	}
	return pq.Alg(p[2]), nil
}

// DeriveNode walks p from the master node of seed. Intermediate nodes are wiped.
func DeriveNode(seed []byte, p Path) (Node, error) {
	n, err := Master(seed)
	if err != nil {
		return n, err
	}
	for _, i := range p {
		c, err := n.Child(i)
		n.Wipe()
		if err != nil {
			return c, err
		}
		n = c
	}
	return n, nil
}

// DeriveLeaf returns the key seed for a PQHD v1 account path.
func DeriveLeaf(seed []byte, p Path) ([LeafSize]byte, error) {
	if _, err := p.Validate(); err != nil {
		return [LeafSize]byte{}, err
	}
	n, err := DeriveNode(seed, p)
	if err != nil {
		return [LeafSize]byte{}, err
	}
	defer n.Wipe()
	return n.Leaf(), nil
}

// DeriveKey derives the SLH-DSA key for a PQHD v1 account path; the
// algorithm is taken from the path's third level.
func DeriveKey(seed []byte, p Path) (*pq.PrivateKey, error) {
	alg, err := p.Validate()
	if err != nil {
		return nil, err
	}
	leaf, err := DeriveLeaf(seed, p)
	if err != nil {
		return nil, err
	}
	defer clear(leaf[:])
	return pq.KeyFromSeed(alg, leaf[:])
}

// DeriveAccount derives the key at m/5051'/chainId'/alg'/account'.
func DeriveAccount(seed []byte, chainID uint64, alg pq.Alg, account uint32) (*pq.PrivateKey, error) {
	p, err := AccountPath(chainID, alg, account)
	if err != nil {
		return nil, err
	}
	return DeriveKey(seed, p)
}

// SeedFromMnemonic normalizes and validates an English BIP39 mnemonic and
// returns its 64-byte seed.
func SeedFromMnemonic(mnemonic, passphrase string) ([]byte, error) {
	m := bip39.Normalize(mnemonic)
	if _, err := bip39.EntropyFromMnemonic(m); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMnemonic, err)
	}
	return bip39.Seed(m, passphrase), nil
}

// keygenStream returns the first size bytes of the stream pq.KeyFromSeed reads.
func keygenStream(alg pq.Alg, leaf []byte, size int) []byte {
	h := sha3.NewSHAKE256()
	h.Write([]byte("PQCHAIN/KEYGEN/v1"))
	h.Write([]byte{byte(alg)})
	h.Write(leaf)
	out := make([]byte, size)
	h.Read(out)
	return out
}
