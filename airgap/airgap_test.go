package airgap

import (
	"strings"
	"testing"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/pqmsg"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/ur"
)

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

// carry sends a payload through UR parts as the QR channel would.
func carry(t *testing.T, typ string, payload []byte, frag int) []byte {
	t.Helper()
	parts := Parts(typ, payload, frag, 5)
	d := ur.NewDecoder(typ)
	for _, p := range parts {
		done, err := d.Receive(p)
		if err != nil {
			t.Fatal(err)
		}
		if done {
			return d.Result()
		}
	}
	t.Fatalf("%s: not complete after %d parts", typ, len(parts))
	return nil
}

func TestRoundTrip(t *testing.T) {
	seed, _ := pqhd.SeedFromMnemonic(mnemonic, "")
	exp, err := ExportAccounts(seed, "test signer", 7777, pq.AlgSLHDSASHAKE128f, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	accPayload := carry(t, TypeAccounts, exp, FragAccounts)
	meta, accs, err := ParseAccounts(accPayload)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := pqhd.DeriveAccount(seed, 7777, pq.AlgSLHDSASHAKE128f, 1)
	if len(accs) != 3 || accs[1].Address != want.Address().Hex() || accs[1].Index != 1 || accs[1].ChainID != 7777 || len(meta.Fingerprint) != 8 {
		t.Fatalf("accounts %+v", accs)
	}
	t.Logf("pairing payload %d bytes, %d frame(s)", len(exp), len(Parts(TypeAccounts, exp, FragAccounts, 0)))

	// Transaction: wallet builds the request, signer signs, wallet assembles.
	acc := accs[1]
	pub := want.Public().Bytes
	tx := txbuild.Request{ChainID: "7777", Nonce: "4", GasPrice: "1000000000", Gas: "21000", To: "0x000000000000000000000000000000000000bEEF", Value: "12345"}
	reqB, id, err := NewTxRequest(acc, pub, "https://dapp.example", tx)
	if err != nil {
		t.Fatal(err)
	}
	req, err := ParseRequest(carry(t, TypeRequest, reqB, FragRequest))
	if err != nil {
		t.Fatal(err)
	}
	if req.Origin != "https://dapp.example" || req.Tx.Value != "12345" {
		t.Fatalf("request %+v", req)
	}
	sigB, err := Sign(seed, req)
	if err != nil {
		t.Fatal(err)
	}
	sigFrames := Parts(TypeSignature, sigB, FragSignature, 0)
	t.Logf("tx request %d bytes, %d frame(s); signature payload %d bytes, %d frames (%d chars each)",
		len(reqB), len(Parts(TypeRequest, reqB, FragRequest, 0)), len(sigB), len(sigFrames), len(sigFrames[0]))
	sig, err := ParseSignature(carry(t, TypeSignature, sigB, FragSignature), id)
	if err != nil {
		t.Fatal(err)
	}
	res, err := txbuild.Assemble(&tx, want.Public(), sig.Signature)
	if err != nil || res.From != want.Address().Hex() {
		t.Fatalf("assemble: %v", err)
	}
	if _, err := ParseSignature(sigB, make([]byte, 16)); err == nil {
		t.Fatal("signature for another request accepted")
	}

	// The signer refuses a request whose public key is not the key at the path.
	bad := *req
	bad.PublicKey = append([]byte(nil), pub...)
	bad.PublicKey[0] ^= 1
	if _, err := Sign(seed, &bad); err != ErrMismatch {
		t.Fatalf("mismatch: %v", err)
	}
	// ... and a transaction for another chain than the path's.
	tx2 := tx
	tx2.ChainID = "1"
	if _, _, err := NewTxRequest(acc, pub, "x", tx2); err == nil {
		t.Fatal("cross-chain request built")
	}
	evil := *req
	evil.Tx = &tx2
	if _, err := ParseRequest(marshal(&evil)); err == nil {
		t.Fatal("cross-chain request parsed")
	}

	// Message.
	mReq, mid, err := NewMsgRequest(acc, pub, "https://dapp.example", "text", "登录 nonce 7")
	if err != nil {
		t.Fatal(err)
	}
	mr, _ := ParseRequest(mReq)
	mSig, err := Sign(seed, mr)
	if err != nil {
		t.Fatal(err)
	}
	ms, _ := ParseSignature(mSig, mid)
	h := pqmsg.HashText([]byte("登录 nonce 7"))
	if !pq.Verify(want.Public(), "PQCHAIN/EVM/v1/7777", h[:], ms.Signature) {
		t.Fatal("message signature does not verify under the chain's precompile domain")
	}
	if pq.Verify(want.Public(), pqmsg.DomainEVM, h[:], ms.Signature) || pq.Verify(want.Public(), pqmsg.Domain(9999), h[:], ms.Signature) {
		t.Fatal("message signature verifies without the chain id or on another chain")
	}
	if pq.Verify(want.Public(), pq.DomainTx, h[:], ms.Signature) {
		t.Fatal("message signature verifies as a transaction signature")
	}
}

func TestPartsAreQRAlphanumeric(t *testing.T) {
	for _, p := range Parts(TypeSignature, make([]byte, 7900), FragSignature, 2) {
		for _, c := range p {
			if !strings.ContainsRune("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:", c) {
				t.Fatalf("char %q is not QR alphanumeric", c)
			}
		}
	}
}
