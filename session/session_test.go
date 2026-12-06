package session

import (
	"errors"
	"testing"

	"github.com/wanchain/pure-pq-chain/core/types"
	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/vault"
)

const mAbandon = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

// Light KDF keeps the tests fast; the extension uses pq.StandardKDF.
var kdf = pq.LightKDF

func TestVaultRoundTrip(t *testing.T) {
	v, err := NewVault(" Abandon "+mAbandon[8:], "TREZOR", "pw", kdf)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := vault.Decrypt(v, "wrong"); !errors.Is(err, vault.ErrDecrypt) {
		t.Fatalf("wrong password: %v", err)
	}
	s, err := vault.Decrypt(v, "pw")
	if err != nil {
		t.Fatal(err)
	}
	m, _ := s.Mnemonic()
	if m != mAbandon || s.Passphrase != "TREZOR" {
		t.Fatalf("got %q %q", m, s.Passphrase)
	}
	// Tampering with the ciphertext must fail closed.
	bad := append([]byte(nil), v...)
	for i := len(bad) - 10; i < len(bad); i++ {
		if bad[i] >= '0' && bad[i] <= '8' {
			bad[i]++
			break
		}
	}
	if _, err := vault.Decrypt(bad, "pw"); err == nil {
		t.Fatal("tampered vault decrypted")
	}
	if _, err := NewVault("abandon abandon", "", "pw", kdf); err == nil {
		t.Fatal("bad mnemonic accepted")
	}
	if _, err := NewVault(mAbandon, "", "", kdf); err == nil {
		t.Fatal("empty password accepted")
	}
}

// The session must derive exactly the published PQHD v1 vectors.
func TestSessionMatchesVectors(t *testing.T) {
	v, _ := NewVault(mAbandon, "", "pw", kdf)
	var s Session
	if _, err := s.Account(7777, pq.AlgSLHDSASHAKE128f, 0); !errors.Is(err, ErrLocked) {
		t.Fatalf("locked account: %v", err)
	}
	if err := s.Unlock(v, "pw"); err != nil {
		t.Fatal(err)
	}
	want, err := pqhd.MakeVector(pqhd.VectorInput{Mnemonic: mAbandon, ChainID: 7777, Alg: pq.AlgSLHDSASHAKE128f, Account: 0})
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Account(7777, pq.AlgSLHDSASHAKE128f, 0)
	if err != nil {
		t.Fatal(err)
	}
	if a.PublicKey != "0x"+want.PublicKey || a.Path != want.Path {
		t.Fatalf("account %+v != vector %s", a, want.Address)
	}
	s.Lock()
	if s.Unlocked() {
		t.Fatal("still unlocked")
	}
}

func TestSignTransaction(t *testing.T) {
	v, _ := NewVault(mAbandon, "", "pw", kdf)
	var s Session
	if err := s.Unlock(v, "pw"); err != nil {
		t.Fatal(err)
	}
	alg := pq.AlgSLHDSASHAKE128f
	a, _ := s.Account(7777, alg, 1)
	r := &txbuild.Request{ChainID: "7777", Nonce: "0x3", GasPrice: "1000000000", Gas: "21000",
		To: "0x00000000000000000000000000000000000000aa", Value: "12345"}
	res, err := s.SignTransaction(alg, 1, a.Address, r)
	if err != nil {
		t.Fatal(err)
	}
	if res.From != a.Address {
		t.Fatalf("from %s want %s", res.From, a.Address)
	}
	tx := new(types.Transaction)
	if err := tx.UnmarshalBinary(mustHex(t, res.Raw)); err != nil {
		t.Fatal(err)
	}
	if from, err := tx.Verify(tx.ChainID()); err != nil || from.Hex() != a.Address {
		t.Fatalf("verify: %v %s", err, from.Hex())
	}
	if tx.Nonce() != 3 || tx.Value().Int64() != 12345 || tx.Gas() != 21000 {
		t.Fatal("fields")
	}
	// Wrong from address is refused.
	if _, err := s.SignTransaction(alg, 0, a.Address, r); err == nil {
		t.Fatal("signed with mismatched from")
	}

	// External signing path: SigningHash + Assemble reproduce the same tx.
	k, _ := pqhd.DeriveAccount(mustSeed(t), 7777, alg, 1)
	h, err := txbuild.SigningHash(r, k.Public())
	if err != nil {
		t.Fatal(err)
	}
	sig, _ := k.Sign(pq.DomainTx, h.Bytes())
	res2, err := txbuild.Assemble(r, k.Public(), sig)
	if err != nil || res2.From != a.Address {
		t.Fatalf("assemble: %v", err)
	}
	sig[10] ^= 1
	if _, err := txbuild.Assemble(r, k.Public(), sig); err == nil {
		t.Fatal("bad signature assembled")
	}
	// Signing under a different chain id than the request must not verify.
	r2 := *r
	r2.ChainID = "7778"
	if _, err := txbuild.Assemble(&r2, k.Public(), sig); err == nil {
		t.Fatal("cross-chain signature assembled")
	}
}

func TestRequestErrors(t *testing.T) {
	for _, r := range []txbuild.Request{
		{Nonce: "0", GasPrice: "1", Gas: "21000"},                             // no chainId
		{ChainID: "0", Nonce: "0", GasPrice: "1", Gas: "21000"},               // zero chainId
		{ChainID: "1", Nonce: "-1", GasPrice: "1", Gas: "21000"},              // negative
		{ChainID: "1", Nonce: "0", GasPrice: "1", Gas: "0x1ffffffffffffffff"}, // overflow
		{ChainID: "1", Nonce: "0", GasPrice: "1", Gas: "21000", To: "0x1234"}, // bad to
		{ChainID: "1", Nonce: "0", GasPrice: "1", Gas: "21000", Data: "0xzz"}, // bad data
		{ChainID: "1", Nonce: "0", GasPrice: "1.5", Gas: "21000"},             // not an integer
	} {
		if _, err := r.TxData(); err == nil {
			t.Errorf("accepted %+v", r)
		}
	}
}

func mustSeed(t *testing.T) []byte {
	seed, err := pqhd.SeedFromMnemonic(mAbandon, "")
	if err != nil {
		t.Fatal(err)
	}
	return seed
}

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	var b []byte
	for i := 2; i+1 < len(s); i += 2 {
		var x byte
		for _, c := range s[i : i+2] {
			x <<= 4
			switch {
			case c >= '0' && c <= '9':
				x |= byte(c - '0')
			case c >= 'a' && c <= 'f':
				x |= byte(c-'a') + 10
			default:
				t.Fatalf("bad hex %q", s)
			}
		}
		b = append(b, x)
	}
	return b
}
