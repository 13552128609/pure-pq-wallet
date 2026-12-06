// Package vault encrypts the wallet's secrets (BIP39 entropy and optional
// BIP39 passphrase) with Argon2id + AES-256-GCM, the same primitives as the
// chain's pqwallet keystore.
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"golang.org/x/crypto/argon2"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
)

// Version is the vault file format version.
const Version = 1

// aad binds the ciphertext to this format and purpose.
const aad = "PQWALLET/VAULT/v1"

var (
	ErrDecrypt     = errors.New("vault: wrong password or corrupted vault")
	ErrUnsupported = errors.New("vault: unsupported format")
)

// Secrets is the plaintext stored in the vault.
type Secrets struct {
	// Entropy is the BIP39 entropy (16..32 bytes). The mnemonic is rebuilt from it.
	Entropy []byte `json:"entropy"`
	// Passphrase is the optional BIP39 passphrase ("25th word").
	Passphrase string `json:"passphrase,omitempty"`
	// Imported holds keys imported from pqwallet keystores; they are not
	// derived from the mnemonic, so the mnemonic alone cannot restore them.
	Imported []ImportedKey `json:"imported,omitempty"`
}

// ImportedKey is a raw FIPS 205 private key (pq.PrivateKey.Bytes).
type ImportedKey struct {
	Alg uint8  `json:"alg"`
	Key []byte `json:"key"`
}

// Wipe zeroes the entropy and imported keys. Go strings cannot be wiped.
func (s *Secrets) Wipe() {
	clear(s.Entropy)
	for _, k := range s.Imported {
		clear(k.Key)
	}
}

// Mnemonic returns the BIP39 mnemonic of the stored entropy.
func (s *Secrets) Mnemonic() (string, error) { return bip39.NewMnemonic(s.Entropy) }

// Seed returns the 64-byte BIP39 seed.
func (s *Secrets) Seed() ([]byte, error) {
	m, err := s.Mnemonic()
	if err != nil {
		return nil, err
	}
	return bip39.Seed(m, s.Passphrase), nil
}

// KDF describes the Argon2id parameters stored in the vault header.
type KDF struct {
	Name    string `json:"name"`
	Salt    string `json:"salt"`
	Time    uint32 `json:"t"`
	Memory  uint32 `json:"mKiB"`
	Threads uint8  `json:"p"`
}

// File is the JSON document kept in chrome.storage.local.
type File struct {
	Version int `json:"version"`
	KDF     KDF `json:"kdf"`
	Cipher  struct {
		Name       string `json:"name"`
		Nonce      string `json:"nonce"`
		Ciphertext string `json:"ciphertext"`
	} `json:"cipher"`
}

// Encrypt seals s under password.
func Encrypt(s *Secrets, password string, p pq.KDFParams) ([]byte, error) {
	if _, err := s.Mnemonic(); err != nil {
		return nil, err
	}
	if password == "" {
		return nil, errors.New("vault: empty password")
	}
	salt := make([]byte, 16)
	nonce := make([]byte, 12)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	aead, err := newAEAD(password, salt, p.Time, p.MemoryKiB, p.Threads)
	if err != nil {
		return nil, err
	}
	pt, err := json.Marshal(s)
	if err != nil {
		return nil, err
	}
	defer clear(pt)
	var f File
	f.Version = Version
	f.KDF = KDF{Name: "argon2id", Salt: hex.EncodeToString(salt), Time: p.Time, Memory: p.MemoryKiB, Threads: p.Threads}
	f.Cipher.Name = "aes-256-gcm"
	f.Cipher.Nonce = hex.EncodeToString(nonce)
	f.Cipher.Ciphertext = hex.EncodeToString(aead.Seal(nil, nonce, pt, []byte(aad)))
	return json.Marshal(&f)
}

// Params returns the Argon2id parameters a vault was sealed with, so it can be
// re-sealed with the same cost after a change.
func Params(data []byte) (pq.KDFParams, error) {
	var f File
	if err := json.Unmarshal(data, &f); err != nil || f.Version != Version {
		return pq.KDFParams{}, ErrUnsupported
	}
	return pq.KDFParams{Time: f.KDF.Time, MemoryKiB: f.KDF.Memory, Threads: f.KDF.Threads}, nil
}

// Decrypt opens a vault document.
func Decrypt(data []byte, password string) (*Secrets, error) {
	var f File
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnsupported, err)
	}
	if f.Version != Version || f.KDF.Name != "argon2id" || f.Cipher.Name != "aes-256-gcm" {
		return nil, ErrUnsupported
	}
	// Refuse absurd parameters from a tampered file instead of hanging the worker.
	if f.KDF.Time == 0 || f.KDF.Time > 16 || f.KDF.Memory < 8*1024 || f.KDF.Memory > 1024*1024 || f.KDF.Threads == 0 {
		return nil, ErrUnsupported
	}
	salt, err1 := hex.DecodeString(f.KDF.Salt)
	nonce, err2 := hex.DecodeString(f.Cipher.Nonce)
	ct, err3 := hex.DecodeString(f.Cipher.Ciphertext)
	if errors.Join(err1, err2, err3) != nil || len(nonce) != 12 {
		return nil, ErrUnsupported
	}
	aead, err := newAEAD(password, salt, f.KDF.Time, f.KDF.Memory, f.KDF.Threads)
	if err != nil {
		return nil, err
	}
	pt, err := aead.Open(nil, nonce, ct, []byte(aad))
	if err != nil {
		return nil, ErrDecrypt
	}
	defer clear(pt)
	var s Secrets
	if err := json.Unmarshal(pt, &s); err != nil {
		return nil, ErrDecrypt
	}
	if _, err := s.Mnemonic(); err != nil {
		s.Wipe()
		return nil, ErrDecrypt
	}
	return &s, nil
}

func newAEAD(password string, salt []byte, t, m uint32, p uint8) (cipher.AEAD, error) {
	key := argon2.IDKey([]byte(password), salt, t, m, p, 32)
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
