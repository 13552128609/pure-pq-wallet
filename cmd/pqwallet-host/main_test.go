package main

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/session"
	"github.com/wanchain/pure-pq-wallet/txbuild"
)

func frame(v any) []byte {
	b, _ := json.Marshal(v)
	var out bytes.Buffer
	binary.Write(&out, binary.LittleEndian, uint32(len(b)))
	out.Write(b)
	return out.Bytes()
}

func TestNativeProtocol(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PQWALLET_HOST_HOME", dir)
	v, _ := session.NewVault("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", "", "helper-pw", pq.LightKDF)
	os.WriteFile(filepath.Join(dir, "vault.json"), v, 0o600)

	// Phase 1: hello, wrong password, unlock, accounts.
	var in bytes.Buffer
	in.Write(frame(map[string]any{"id": 1, "method": "hello"}))
	in.Write(frame(map[string]any{"id": 2, "method": "sign", "payload": "0x00"}))
	in.Write(frame(map[string]any{"id": 3, "method": "unlock", "password": "wrong"}))
	in.Write(frame(map[string]any{"id": 4, "method": "unlock", "password": "helper-pw"}))
	in.Write(frame(map[string]any{"id": 5, "method": "accounts", "chainId": 7777, "count": 2}))
	var out bytes.Buffer
	if err := serve(&in, &out); err != io.EOF {
		t.Fatal(err)
	}
	resps := readAll(t, &out)
	if resps[0]["ok"].(map[string]any)["hasVault"] != true || resps[0]["ok"].(map[string]any)["unlocked"] != false {
		t.Fatalf("hello %v", resps[0])
	}
	if resps[1]["error"] == nil || resps[2]["error"] == nil || resps[3]["ok"] != true {
		t.Fatalf("locked/unlock %v %v %v", resps[1], resps[2], resps[3])
	}
	accHex := resps[4]["ok"].(map[string]any)["payload"].(string)
	accB, _ := hex.DecodeString(strings.TrimPrefix(accHex, "0x"))
	_, accs, err := airgap.ParseAccounts(accB)
	if err != nil || len(accs) != 2 {
		t.Fatalf("accounts %v", err)
	}

	// Phase 2: sign a request built the way the extension builds it.
	tx := txbuild.Request{ChainID: "7777", Nonce: "0", GasPrice: "1000000000", Gas: "21000", To: "0x000000000000000000000000000000000000bEEF", Value: "1"}
	pub, _ := hex.DecodeString(strings.TrimPrefix(accs[0].PublicKey, "0x"))
	reqB, id, _ := airgap.NewTxRequest(accs[0], pub, "test", tx)
	in.Reset()
	out.Reset()
	in.Write(frame(map[string]any{"id": 6, "method": "unlock", "password": "helper-pw"}))
	in.Write(frame(map[string]any{"id": 7, "method": "sign", "payload": "0x" + hex.EncodeToString(reqB)}))
	in.Write(frame(map[string]any{"id": 8, "method": "lock"}))
	in.Write(frame(map[string]any{"id": 9, "method": "sign", "payload": "0x" + hex.EncodeToString(reqB)}))
	serve(&in, &out)
	resps = readAll(t, &out)
	sigHex := resps[1]["ok"].(map[string]any)["payload"].(string)
	sigB, _ := hex.DecodeString(strings.TrimPrefix(sigHex, "0x"))
	sig, err := airgap.ParseSignature(sigB, id)
	if err != nil {
		t.Fatal(err)
	}
	res, err := txbuild.Assemble(&tx, pq.PublicKey{Alg: pq.Alg(accs[0].Alg), Bytes: pub}, sig.Signature)
	if err != nil || res.From != accs[0].Address {
		t.Fatalf("assemble %v", err)
	}
	if resps[3]["error"] == nil {
		t.Fatal("signed after lock")
	}
}

func readAll(t *testing.T, r io.Reader) []map[string]any {
	t.Helper()
	var out []map[string]any
	for {
		var n uint32
		if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
			return out
		}
		b := make([]byte, n)
		io.ReadFull(r, b)
		var m map[string]any
		json.Unmarshal(b, &m)
		out = append(out, m)
	}
}
