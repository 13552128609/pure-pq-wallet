// Package session holds the unlocked wallet inside the signing worker. It is
// the only place the BIP39 seed and private keys exist in memory.
package session

import (
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/ethereum/go-ethereum/common"
	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/bip39"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/pqmsg"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/vault"
)

var (
	ErrLocked        = errors.New("wallet is locked")
	ErrUnknownAcct   = errors.New("unknown account")
	ErrDuplicateAcct = errors.New("account already in the wallet")
)

// Account types.
const (
	TypeHD       = "hd"       // derived from the mnemonic (PQHD v1)
	TypeImported = "imported" // imported from a pqwallet keystore
)

// Account is the public description of an account.
type Account struct {
	Type      string `json:"type"`
	Path      string `json:"path,omitempty"` // hd only
	Alg       uint8  `json:"alg"`
	AlgName   string `json:"algName"`
	Index     uint32 `json:"index"` // hd only
	PublicKey string `json:"publicKey"`
	Address   string `json:"address"`
}

// Ref selects the key for an operation: an HD account (Alg, Index on the
// transaction's chain) or an imported account (Address).
type Ref struct {
	Type    string `json:"type"`
	Alg     uint8  `json:"alg"`
	Index   uint32 `json:"index"`
	Address string `json:"address"`
}

type keyID struct {
	chain uint64
	alg   pq.Alg
	index uint32
}

// Session is an unlocked wallet. The zero value is locked.
type Session struct {
	mu       sync.Mutex
	seed     []byte
	keys     map[keyID]*pq.PrivateKey
	imported map[common.Address]*pq.PrivateKey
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

// Unlock decrypts the vault and keeps the seed and imported keys in memory.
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
	imported := map[common.Address]*pq.PrivateKey{}
	for _, ik := range sec.Imported {
		k, err := pq.PrivateKeyFromBytes(pq.Alg(ik.Alg), ik.Key)
		if err != nil {
			clear(seed)
			return fmt.Errorf("vault: imported key: %w", err)
		}
		imported[k.Address()] = k
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lockLocked()
	s.seed = seed
	s.keys = map[keyID]*pq.PrivateKey{}
	s.imported = imported
	return nil
}

// Lock forgets the seed and all keys.
func (s *Session) Lock() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lockLocked()
}

func (s *Session) lockLocked() {
	clear(s.seed)
	s.seed = nil
	s.keys = nil // dropped for the GC; circl keys cannot be wiped in place
	s.imported = nil
}

// Unlocked reports whether the seed is in memory.
func (s *Session) Unlocked() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seed != nil
}

func (s *Session) hdKey(chain uint64, alg pq.Alg, index uint32) (*pq.PrivateKey, error) {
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

func (s *Session) importedKey(addr string) (*pq.PrivateKey, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seed == nil {
		return nil, ErrLocked
	}
	if !common.IsHexAddress(addr) {
		return nil, ErrUnknownAcct
	}
	k := s.imported[common.HexToAddress(addr)]
	if k == nil {
		return nil, ErrUnknownAcct
	}
	return k, nil
}

// Key resolves a Ref on chain.
func (s *Session) Key(chain uint64, r Ref) (*pq.PrivateKey, error) {
	switch r.Type {
	case TypeHD, "":
		alg, err := AlgOf(r.Alg)
		if err != nil {
			return nil, err
		}
		return s.hdKey(chain, alg, r.Index)
	case TypeImported:
		return s.importedKey(r.Address)
	}
	return nil, fmt.Errorf("unknown account type %q", r.Type)
}

// AlgOf maps an algorithm id (0 = default) to a valid pq.Alg.
func AlgOf(id uint8) (pq.Alg, error) {
	a := pq.Alg(id)
	if id == 0 {
		a = pq.Default
	}
	if !a.Valid() {
		return 0, fmt.Errorf("unknown alg %d", id)
	}
	return a, nil
}

func describe(typ string, k *pq.PrivateKey) *Account {
	pub := k.Public()
	return &Account{Type: typ, Alg: uint8(pub.Alg), AlgName: pub.Alg.String(),
		PublicKey: fmt.Sprintf("0x%x", pub.Bytes), Address: k.Address().Hex()}
}

// Account derives (and caches) one HD account.
func (s *Session) Account(chain uint64, alg pq.Alg, index uint32) (*Account, error) {
	k, err := s.hdKey(chain, alg, index)
	if err != nil {
		return nil, err
	}
	p, _ := pqhd.AccountPath(chain, alg, index)
	a := describe(TypeHD, k)
	a.Path, a.Index = p.String(), index
	return a, nil
}

// ImportedAccounts lists the imported accounts.
func (s *Session) ImportedAccounts() ([]*Account, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seed == nil {
		return nil, ErrLocked
	}
	out := make([]*Account, 0, len(s.imported))
	for _, k := range s.imported {
		out = append(out, describe(TypeImported, k))
	}
	return out, nil
}

// SignTransaction signs r with the account ref selects on r's chain. If from
// is non-empty it must match the account's address.
func (s *Session) SignTransaction(ref Ref, from string, r *txbuild.Request) (*txbuild.Result, error) {
	d, err := r.TxData()
	if err != nil {
		return nil, err
	}
	if !d.ChainID.IsUint64() {
		return nil, errors.New("chainId out of range")
	}
	k, err := s.Key(d.ChainID.Uint64(), ref)
	if err != nil {
		return nil, err
	}
	if from != "" && !strings.EqualFold(from, k.Address().Hex()) {
		return nil, fmt.Errorf("from %s does not match the selected account %s", from, k.Address().Hex())
	}
	return txbuild.Sign(r, k)
}

// ---- operations that change or reveal the vault: all re-check the password ----

// reseal decrypts vaultJSON with password, lets edit change the secrets and
// re-encrypts with the same KDF cost.
func reseal(vaultJSON []byte, password string, edit func(*vault.Secrets) error) ([]byte, error) {
	sec, err := vault.Decrypt(vaultJSON, password)
	if err != nil {
		return nil, err
	}
	defer sec.Wipe()
	if err := edit(sec); err != nil {
		return nil, err
	}
	p, err := vault.Params(vaultJSON)
	if err != nil {
		return nil, err
	}
	return vault.Encrypt(sec, password, p)
}

// ImportKeystore adds the key in a pqwallet keystore to the vault. It returns
// the new vault document (the caller stores it) and the account.
func (s *Session) ImportKeystore(vaultJSON []byte, password string, keystore []byte, keystorePassword string) ([]byte, *Account, error) {
	if !s.Unlocked() {
		return nil, nil, ErrLocked
	}
	k, err := pq.DecryptKey(keystore, keystorePassword)
	if err != nil {
		return nil, nil, err
	}
	addr := k.Address()
	newVault, err := reseal(vaultJSON, password, func(sec *vault.Secrets) error {
		for _, ik := range sec.Imported {
			if old, err := pq.PrivateKeyFromBytes(pq.Alg(ik.Alg), ik.Key); err == nil && old.Address() == addr {
				return ErrDuplicateAcct
			}
		}
		sec.Imported = append(sec.Imported, vault.ImportedKey{Alg: uint8(k.Alg()), Key: k.Bytes()})
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	s.mu.Lock()
	if s.imported != nil {
		s.imported[addr] = k
	}
	s.mu.Unlock()
	return newVault, describe(TypeImported, k), nil
}

// RemoveImported deletes an imported key from the vault.
func (s *Session) RemoveImported(vaultJSON []byte, password, address string) ([]byte, error) {
	if !common.IsHexAddress(address) {
		return nil, ErrUnknownAcct
	}
	addr := common.HexToAddress(address)
	newVault, err := reseal(vaultJSON, password, func(sec *vault.Secrets) error {
		kept := sec.Imported[:0]
		found := false
		for _, ik := range sec.Imported {
			if k, err := pq.PrivateKeyFromBytes(pq.Alg(ik.Alg), ik.Key); err == nil && k.Address() == addr {
				clear(ik.Key)
				found = true
				continue
			}
			kept = append(kept, ik)
		}
		if !found {
			return ErrUnknownAcct
		}
		sec.Imported = kept
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	delete(s.imported, addr)
	s.mu.Unlock()
	return newVault, nil
}

// ExportKeystore re-checks the wallet password and returns the account's key
// as a pqwallet keystore encrypted under exportPassword.
func (s *Session) ExportKeystore(vaultJSON []byte, password string, chain uint64, ref Ref, exportPassword string, p pq.KDFParams) ([]byte, error) {
	// The exported file holds a raw key; require at least the wallet's own minimum.
	if len(exportPassword) < 8 {
		return nil, errors.New("export password must be at least 8 characters")
	}
	sec, err := vault.Decrypt(vaultJSON, password)
	if err != nil {
		return nil, err
	}
	sec.Wipe()
	k, err := s.Key(chain, ref)
	if err != nil {
		return nil, err
	}
	return pq.EncryptKey(k, exportPassword, p)
}

// RevealMnemonic re-checks the password and returns the mnemonic for backup.
func RevealMnemonic(vaultJSON []byte, password string) (mnemonic string, hasPassphrase bool, err error) {
	sec, err := vault.Decrypt(vaultJSON, password)
	if err != nil {
		return "", false, err
	}
	defer sec.Wipe()
	m, err := sec.Mnemonic()
	return m, sec.Passphrase != "", err
}

// SignMessage signs a 32-byte message under the precompile's context on
// chain (pqmsg.Domain(chain)) with the account ref selects on chain.
func (s *Session) SignMessage(chain uint64, ref Ref, msg [32]byte) (*pq.PrivateKey, []byte, error) {
	k, err := s.Key(chain, ref)
	if err != nil {
		return nil, nil, err
	}
	if chain == 0 {
		return nil, nil, errors.New("session: message signing needs the chain id")
	}
	sig, err := k.Sign(pqmsg.Domain(chain), msg[:])
	return k, sig, err
}

// ---- offline signer side of the air-gap protocol (signer/ page) ----

// ExportAirgapAccounts returns the pairing payload for accounts [from, from+count).
func (s *Session) ExportAirgapAccounts(device string, chainID uint64, from, count uint32) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seed == nil {
		return nil, ErrLocked
	}
	return airgap.ExportAccounts(s.seed, device, chainID, pq.Default, from, count)
}

// SignAirgap signs a parsed request with the key at its path.
func (s *Session) SignAirgap(r *airgap.Request) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seed == nil {
		return nil, ErrLocked
	}
	return airgap.Sign(s.seed, r)
}
