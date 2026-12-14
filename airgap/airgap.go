// Package airgap is the protocol between the wallet and an offline signer
// (docs/m5.md). Everything travels as UR strings (package ur) shown as
// animated QR codes, or as plain text:
//
//	ur:pq-accounts        signer -> wallet   pairing: paths and public keys
//	ur:pq-sign-request    wallet -> signer   a transaction or a message to sign
//	ur:pq-signature       signer -> wallet   the SLH-DSA signature
//
// The signer never trusts the request's hash: it rebuilds the transaction (or
// message hash) from the fields it displays, derives the key from the path,
// checks the public key, and signs that.
package airgap

import (
	"crypto/rand"
	"crypto/sha3"
	"errors"
	"fmt"
	"strings"

	"github.com/fxamacker/cbor/v2"
	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/pqmsg"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/ur"
)

const (
	Version = 1

	TypeAccounts  = "pq-accounts"
	TypeRequest   = "pq-sign-request"
	TypeSignature = "pq-signature"

	KindTx  = "tx"
	KindMsg = "msg"

	// Frame payload sizes: small enough for a phone camera to read each QR
	// reliably at a few frames per second.
	FragAccounts  = 400
	FragRequest   = 300
	FragSignature = 300
)

var (
	ErrVersion  = errors.New("airgap: unsupported version")
	ErrMismatch = errors.New("airgap: request does not match the key at its path")
)

// Account is one paired account.
type Account struct {
	Path      string `cbor:"1,keyasint" json:"path"`
	Alg       uint8  `cbor:"2,keyasint" json:"alg"`
	PublicKey []byte `cbor:"3,keyasint" json:"publicKey"`
}

// Accounts is the pairing payload.
type Accounts struct {
	Version     int       `cbor:"1,keyasint" json:"version"`
	Fingerprint []byte    `cbor:"2,keyasint" json:"fingerprint"` // identifies the seed, reveals nothing about it
	Device      string    `cbor:"3,keyasint" json:"device"`
	Accounts    []Account `cbor:"4,keyasint" json:"accounts"`
}

// Request asks the signer to sign a transaction or a message.
type Request struct {
	Version   int              `cbor:"1,keyasint" json:"version"`
	ID        []byte           `cbor:"2,keyasint" json:"id"` // 16 random bytes, echoed in the signature
	Kind      string           `cbor:"3,keyasint" json:"kind"`
	Path      string           `cbor:"4,keyasint" json:"path"`
	Alg       uint8            `cbor:"5,keyasint" json:"alg"`
	PublicKey []byte           `cbor:"6,keyasint" json:"publicKey"`
	Origin    string           `cbor:"7,keyasint" json:"origin"` // who asked (site or the wallet itself), shown on the signer
	Tx        *txbuild.Request `cbor:"8,keyasint,omitempty" json:"tx,omitempty"`
	MsgKind   string           `cbor:"9,keyasint,omitempty" json:"msgKind,omitempty"` // "text" | "hash"
	Message   string           `cbor:"10,keyasint,omitempty" json:"message,omitempty"`
}

// Signature answers a Request.
type Signature struct {
	Version   int    `cbor:"1,keyasint" json:"version"`
	ID        []byte `cbor:"2,keyasint" json:"id"`
	Signature []byte `cbor:"3,keyasint" json:"signature"`
}

var encMode, _ = cbor.CoreDetEncOptions().EncMode()

func marshal(v any) []byte {
	b, err := encMode.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// Parts encodes a payload as UR strings: SeqLen pure parts, then extra mixed
// parts for redundancy (a QR loop shows them all in turn).
func Parts(typ string, payload []byte, maxFrag, extra int) []string {
	e := ur.NewEncoder(typ, payload, maxFrag)
	n := e.SeqLen()
	if n > 1 {
		n += extra
	}
	out := make([]string, n)
	for i := range out {
		out[i] = strings.ToUpper(e.NextPart()) // uppercase -> QR alphanumeric mode
	}
	return out
}

// Fingerprint is a public identifier of the seed (first 8 bytes of a domain-separated hash of the master node).
func Fingerprint(seed []byte) ([]byte, error) {
	m, err := pqhd.Master(seed)
	if err != nil {
		return nil, err
	}
	defer m.Wipe()
	h := sha3.NewSHAKE256()
	h.Write([]byte("PQCHAIN/HD/v1/fingerprint"))
	h.Write(m[:])
	out := make([]byte, 8)
	h.Read(out)
	return out, nil
}

// ExportAccounts builds the pairing payload for accounts [from, from+count) on chainID.
func ExportAccounts(seed []byte, device string, chainID uint64, alg pq.Alg, from, count uint32) ([]byte, error) {
	fp, err := Fingerprint(seed)
	if err != nil {
		return nil, err
	}
	a := Accounts{Version: Version, Fingerprint: fp, Device: device}
	for i := from; i < from+count; i++ {
		p, err := pqhd.AccountPath(chainID, alg, i)
		if err != nil {
			return nil, err
		}
		k, err := pqhd.DeriveKey(seed, p)
		if err != nil {
			return nil, err
		}
		a.Accounts = append(a.Accounts, Account{Path: p.String(), Alg: uint8(alg), PublicKey: k.Public().Bytes})
	}
	return marshal(&a), nil
}

// ParsedAccount is a paired account as the wallet stores it.
type ParsedAccount struct {
	Path      string `json:"path"`
	ChainID   uint64 `json:"chainId"`
	Index     uint32 `json:"index"`
	Alg       uint8  `json:"alg"`
	AlgName   string `json:"algName"`
	PublicKey string `json:"publicKey"`
	Address   string `json:"address"`
}

// ParseAccounts checks a pairing payload and returns its accounts with addresses.
func ParseAccounts(b []byte) (*Accounts, []ParsedAccount, error) {
	var a Accounts
	if err := cbor.Unmarshal(b, &a); err != nil {
		return nil, nil, fmt.Errorf("airgap: accounts: %w", err)
	}
	if a.Version != Version {
		return nil, nil, ErrVersion
	}
	if len(a.Accounts) == 0 || len(a.Accounts) > 100 {
		return nil, nil, errors.New("airgap: accounts: bad count")
	}
	out := make([]ParsedAccount, 0, len(a.Accounts))
	for _, acc := range a.Accounts {
		p, err := pqhd.ParsePath(acc.Path)
		if err != nil {
			return nil, nil, err
		}
		alg, err := p.Validate()
		if err != nil {
			return nil, nil, err
		}
		pub := pq.PublicKey{Alg: alg, Bytes: acc.PublicKey}
		if uint8(alg) != acc.Alg || pub.Validate() != nil {
			return nil, nil, errors.New("airgap: accounts: bad public key")
		}
		out = append(out, ParsedAccount{Path: p.String(), ChainID: uint64(p[1]), Index: p[3], Alg: acc.Alg, AlgName: alg.String(),
			PublicKey: fmt.Sprintf("0x%x", acc.PublicKey), Address: pub.Address().Hex()})
	}
	return &a, out, nil
}

// NewTxRequest builds a transaction signing request for a paired account.
func NewTxRequest(acc ParsedAccount, pub []byte, origin string, tx txbuild.Request) ([]byte, []byte, error) {
	d, err := tx.TxData()
	if err != nil {
		return nil, nil, err
	}
	if !d.ChainID.IsUint64() || d.ChainID.Uint64() != acc.ChainID {
		return nil, nil, fmt.Errorf("airgap: account %s is for chain %d, transaction is for chain %s", acc.Path, acc.ChainID, d.ChainID)
	}
	id := make([]byte, 16)
	rand.Read(id)
	r := Request{Version: Version, ID: id, Kind: KindTx, Path: acc.Path, Alg: acc.Alg, PublicKey: pub, Origin: origin, Tx: &tx}
	return marshal(&r), id, nil
}

// NewMsgRequest builds a message signing request (msgKind "text" or "hash").
func NewMsgRequest(acc ParsedAccount, pub []byte, origin, msgKind, message string) ([]byte, []byte, error) {
	if _, err := MessageHash(msgKind, message); err != nil {
		return nil, nil, err
	}
	id := make([]byte, 16)
	rand.Read(id)
	r := Request{Version: Version, ID: id, Kind: KindMsg, Path: acc.Path, Alg: acc.Alg, PublicKey: pub, Origin: origin, MsgKind: msgKind, Message: message}
	return marshal(&r), id, nil
}

// MessageDomain is the context a message for the account at path is signed
// under: the precompile's context on the path's chain (m/5051'/chainId'/…).
func MessageDomain(path string) (string, error) {
	p, err := pqhd.ParsePath(path)
	if err != nil {
		return "", err
	}
	if len(p) < 2 {
		return "", errors.New("airgap: path has no chain id")
	}
	return pqmsg.Domain(uint64(p[1])), nil
}

// MessageHash is the 32-byte value signed for a message request.
func MessageHash(msgKind, message string) ([32]byte, error) {
	var m [32]byte
	switch msgKind {
	case "text":
		return pqmsg.HashText([]byte(message)), nil
	case "hash":
		b, ok := decodeHex(message)
		if !ok || len(b) != 32 {
			return m, errors.New("airgap: hash message must be 32 bytes of hex")
		}
		copy(m[:], b)
		return m, nil
	}
	return m, fmt.Errorf("airgap: unknown message kind %q", msgKind)
}

// ParseRequest decodes and sanity-checks a request (signer side).
func ParseRequest(b []byte) (*Request, error) {
	var r Request
	if err := cbor.Unmarshal(b, &r); err != nil {
		return nil, fmt.Errorf("airgap: request: %w", err)
	}
	if r.Version != Version {
		return nil, ErrVersion
	}
	if len(r.ID) != 16 {
		return nil, errors.New("airgap: request: bad id")
	}
	p, err := pqhd.ParsePath(r.Path)
	if err != nil {
		return nil, err
	}
	alg, err := p.Validate()
	if err != nil || uint8(alg) != r.Alg {
		return nil, errors.New("airgap: request: path and algorithm disagree")
	}
	switch r.Kind {
	case KindTx:
		if r.Tx == nil {
			return nil, errors.New("airgap: request: missing transaction")
		}
		d, err := r.Tx.TxData()
		if err != nil {
			return nil, err
		}
		if !d.ChainID.IsUint64() || d.ChainID.Uint64() != uint64(p[1]) {
			return nil, errors.New("airgap: request: transaction chainId differs from the path's chainId")
		}
	case KindMsg:
		if _, err := MessageHash(r.MsgKind, r.Message); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("airgap: request: unknown kind %q", r.Kind)
	}
	return &r, nil
}

// Sign derives the key at the request's path from seed, checks it is the key
// the wallet expects, signs the rebuilt transaction or message, and returns
// the signature payload.
func Sign(seed []byte, r *Request) ([]byte, error) {
	p, err := pqhd.ParsePath(r.Path)
	if err != nil {
		return nil, err
	}
	k, err := pqhd.DeriveKey(seed, p)
	if err != nil {
		return nil, err
	}
	if string(k.Public().Bytes) != string(r.PublicKey) {
		return nil, ErrMismatch
	}
	var sig []byte
	switch r.Kind {
	case KindTx:
		h, err := txbuild.SigningHash(r.Tx, k.Public())
		if err != nil {
			return nil, err
		}
		if sig, err = k.Sign(pq.DomainTx, h.Bytes()); err != nil {
			return nil, err
		}
	case KindMsg:
		m, err := MessageHash(r.MsgKind, r.Message)
		if err != nil {
			return nil, err
		}
		dom, err := MessageDomain(r.Path)
		if err != nil {
			return nil, err
		}
		if sig, err = k.Sign(dom, m[:]); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("airgap: unknown kind %q", r.Kind)
	}
	return marshal(&Signature{Version: Version, ID: r.ID, Signature: sig}), nil
}

// ParseSignature decodes a signature payload and checks it answers requestID.
func ParseSignature(b []byte, requestID []byte) (*Signature, error) {
	var s Signature
	if err := cbor.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("airgap: signature: %w", err)
	}
	if s.Version != Version {
		return nil, ErrVersion
	}
	if string(s.ID) != string(requestID) {
		return nil, errors.New("airgap: signature answers a different request")
	}
	return &s, nil
}

func decodeHex(s string) ([]byte, bool) {
	s = strings.TrimPrefix(s, "0x")
	if len(s)%2 != 0 {
		return nil, false
	}
	out := make([]byte, len(s)/2)
	for i := range out {
		hi, ok1 := hexVal(s[2*i])
		lo, ok2 := hexVal(s[2*i+1])
		if !ok1 || !ok2 {
			return nil, false
		}
		out[i] = hi<<4 | lo
	}
	return out, true
}

func hexVal(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}
