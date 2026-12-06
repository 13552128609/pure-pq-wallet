// Package session holds the unlocked wallet inside the signing worker. It is
// the only place the BIP39 seed and private keys exist in memory.
package session

import (
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/vault"
)

var ErrLocked = errors.New("wallet is locked")

// Account is the public description of a derived account.
type Account struct {
	Path      string `json:"path"`
	Alg       uint8  `json:"alg"`
	AlgName   string `json:"algName"`
	Index     uint32 `json:"index"`
	PublicKey string `json:"publicKey"`
	Address   string `json:"address"`
}

type keyID struct {
	chain uint64
	alg   pq.Alg
	index uint32
}

// Session is an unlocked wallet. The zero value is locked.
type Session struct {
	mu   sync.Mutex
	seed []byte
	keys map[keyID]*pq.PrivateKey
}

// NewVault creates a vault for a new or restored mnemonic.
func NewVault(mnemonic, passphrase, password string, p pq.KDFParams) ([]byte, error) {
	ent, err := bip39.EntropyFromMnemonic(bip39.Normalize(mnemonic))
	if err != nil {
		return nil, err
	}
	s := &vault.Secrets{Entropy: ent, Passphrase: passphrase}
	defer s.Wipe()
	return vault.Encrypt(s, password, p)
}

// Unlock decrypts the vault and keeps the seed in memory.
func (s *Session) Unlock(vaultJSON []byte, password string) error {
	sec, err := vault.Decrypt(vaultJSON, password)
	if err != nil {
		return err
	}
	defer sec.Wipe()
	seed, err := sec.Seed()
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lockLocked()
	s.seed = seed
	s.keys = map[keyID]*pq.PrivateKey{}
	return nil
}

// Lock forgets the seed and all derived keys.
func (s *Session) Lock() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lockLocked()
}

func (s *Session) lockLocked() {
	clear(s.seed)
	s.seed = nil
	s.keys = nil // private keys are dropped for the GC; circl keys cannot be wiped in place
}

// Unlocked reports whether the seed is in memory.
func (s *Session) Unlocked() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seed != nil
}

func (s *Session) key(chain uint64, alg pq.Alg, index uint32) (*pq.PrivateKey, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seed == nil {
		return nil, ErrLocked
	}
	id := keyID{chain, alg, index}
	if k := s.keys[id]; k != nil {
		return k, nil
	}
	k, err := pqhd.DeriveAccount(s.seed, chain, alg, index)
	if err != nil {
		return nil, err
	}
	s.keys[id] = k
	return k, nil
}

// Account derives (and caches) one account.
func (s *Session) Account(chain uint64, alg pq.Alg, index uint32) (*Account, error) {
	k, err := s.key(chain, alg, index)
	if err != nil {
		return nil, err
	}
	p, _ := pqhd.AccountPath(chain, alg, index)
	pub := k.Public()
	return &Account{Path: p.String(), Alg: uint8(alg), AlgName: alg.String(), Index: index,
		PublicKey: fmt.Sprintf("0x%x", pub.Bytes), Address: k.Address().Hex()}, nil
}

// SignTransaction signs r with account (alg, index) on r's chain. If from is
// non-empty it must match the account's address.
func (s *Session) SignTransaction(alg pq.Alg, index uint32, from string, r *txbuild.Request) (*txbuild.Result, error) {
	d, err := r.TxData()
	if err != nil {
		return nil, err
	}
	if !d.ChainID.IsUint64() {
		return nil, errors.New("chainId out of range")
	}
	k, err := s.key(d.ChainID.Uint64(), alg, index)
	if err != nil {
		return nil, err
	}
	if from != "" && !strings.EqualFold(from, k.Address().Hex()) {
		return nil, fmt.Errorf("from %s is not account %d (%s)", from, index, k.Address().Hex())
	}
	return txbuild.Sign(r, k)
}
