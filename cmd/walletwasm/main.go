//go:build js && wasm

// Command walletwasm is the signing core of the PQ Wallet extension. It runs
// inside a dedicated Web Worker and is the only code that ever sees the
// mnemonic, seed or private keys.
//
//	GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o extension/wasm/wallet.wasm ./cmd/walletwasm
//
// It registers globalThis.pqwallet with JSON-in/JSON-out functions: each takes
// one JSON string and returns a JSON string {"ok": result} or {"error": "..."}.
// Calls are synchronous; the worker serialises them.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"syscall/js"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
	"github.com/wanchain/pure-pq-wallet/pqmsg"
	"github.com/wanchain/pure-pq-wallet/session"
	"github.com/wanchain/pure-pq-wallet/txbuild"
)

var sess session.Session

// extraAPI collects functions registered by other files (init runs before main).
var extraAPI = map[string]any{}

func main() {
	api := map[string]any{
		"generateMnemonic":    wrap(generateMnemonic),
		"validateMnemonic":    wrap(validateMnemonic),
		"createVault":         wrap(createVault),
		"unlock":              wrap(unlock),
		"lock":                wrap(lock),
		"status":              wrap(status),
		"deriveAccounts":      wrap(deriveAccounts),
		"signTransaction":     wrap(signTransaction),
		"signMessage":         wrap(signMessage),
		"verifyMessage":       wrap(verifyMessage),
		"importKeystore":      wrap(importKeystore),
		"removeImported":      wrap(removeImported),
		"exportKeystore":      wrap(exportKeystore),
		"revealMnemonic":      wrap(revealMnemonic),
		"importedAccounts":    wrap(importedAccounts),
		"signingHash":         wrap(signingHash),
		"assembleTransaction": wrap(assembleTransaction),
	}
	for k, v := range extraAPI {
		api[k] = v
	}
	js.Global().Set("pqwallet", js.ValueOf(api))
	if cb := js.Global().Get("__pqwalletReady"); cb.Type() == js.TypeFunction {
		cb.Invoke()
	}
	select {}
}

type handler func(in json.RawMessage) (any, error)

func wrap(h handler) js.Func {
	return js.FuncOf(func(_ js.Value, args []js.Value) (out any) {
		defer func() {
			if r := recover(); r != nil {
				out = encode(nil, fmt.Errorf("panic: %v", r))
			}
		}()
		in := json.RawMessage("{}")
		if len(args) > 0 && args[0].Type() == js.TypeString {
			in = json.RawMessage(args[0].String())
		}
		return encode(h(in))
	})
}

func encode(v any, err error) string {
	var b []byte
	if err != nil {
		b, _ = json.Marshal(map[string]string{"error": err.Error()})
	} else {
		b, err = json.Marshal(map[string]any{"ok": v})
		if err != nil {
			b, _ = json.Marshal(map[string]string{"error": err.Error()})
		}
	}
	return string(b)
}

func parse[T any](in json.RawMessage) (*T, error) {
	v := new(T)
	if err := json.Unmarshal(in, v); err != nil {
		return nil, fmt.Errorf("bad arguments: %v", err)
	}
	return v, nil
}

func kdf(name string) (pq.KDFParams, error) {
	switch name {
	case "", "standard":
		return pq.StandardKDF, nil
	case "light": // tests only
		return pq.LightKDF, nil
	}
	return pq.KDFParams{}, fmt.Errorf("unknown kdf %q", name)
}

func algOf(id uint8) (pq.Alg, error) {
	a := pq.Alg(id)
	if id == 0 {
		a = pq.Default
	}
	if !a.Valid() {
		return 0, fmt.Errorf("unknown alg %d", id)
	}
	return a, nil
}

// generateMnemonic({words: 24}) -> "mnemonic ..."
func generateMnemonic(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Words int }](in)
	if err != nil {
		return nil, err
	}
	if a.Words == 0 {
		a.Words = 24
	}
	if a.Words%3 != 0 || a.Words < 12 || a.Words > 24 {
		return nil, bip39.ErrWordCount
	}
	ent := make([]byte, a.Words*4/3)
	if _, err := rand.Read(ent); err != nil {
		return nil, err
	}
	defer clear(ent)
	return bip39.NewMnemonic(ent)
}

// validateMnemonic({mnemonic}) -> {valid, normalized, error?}
func validateMnemonic(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Mnemonic string }](in)
	if err != nil {
		return nil, err
	}
	m := bip39.Normalize(a.Mnemonic)
	_, verr := bip39.EntropyFromMnemonic(m)
	out := map[string]any{"valid": verr == nil}
	if verr != nil {
		out["reason"] = verr.Error()
	}
	return out, nil
}

// createVault({mnemonic, passphrase, password, kdf}) -> vault JSON string
func createVault(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Mnemonic, Passphrase, Password, KDF string }](in)
	if err != nil {
		return nil, err
	}
	p, err := kdf(a.KDF)
	if err != nil {
		return nil, err
	}
	v, err := session.NewVault(a.Mnemonic, a.Passphrase, a.Password, p)
	if err != nil {
		return nil, err
	}
	return string(v), nil
}

// unlock({vault, password}) -> true
func unlock(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Vault, Password string }](in)
	if err != nil {
		return nil, err
	}
	if err := sess.Unlock([]byte(a.Vault), a.Password); err != nil {
		return nil, err
	}
	return true, nil
}

func lock(json.RawMessage) (any, error) { sess.Lock(); return true, nil }

func status(json.RawMessage) (any, error) {
	return map[string]any{"unlocked": sess.Unlocked()}, nil
}

// deriveAccounts({chainId, alg, from, count}) -> [Account]
func deriveAccounts(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		ChainID     uint64 `json:"chainId"`
		Alg         uint8  `json:"alg"`
		From, Count uint32
	}](in)
	if err != nil {
		return nil, err
	}
	alg, err := algOf(a.Alg)
	if err != nil {
		return nil, err
	}
	if a.Count == 0 {
		a.Count = 1
	}
	if a.Count > 20 {
		return nil, errors.New("count must be <= 20")
	}
	out := make([]*session.Account, 0, a.Count)
	for i := a.From; i < a.From+a.Count; i++ {
		acc, err := sess.Account(a.ChainID, alg, i)
		if err != nil {
			return nil, err
		}
		out = append(out, acc)
	}
	return out, nil
}

// signTransaction({account: Ref, from, tx: Request}) -> Result
func signTransaction(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Account session.Ref
		From    string
		Tx      txbuild.Request
	}](in)
	if err != nil {
		return nil, err
	}
	return sess.SignTransaction(a.Account, a.From, &a.Tx)
}

// importKeystore({vault, password, keystore, keystorePassword}) -> {vault, account}
func importKeystore(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Vault, Password, Keystore, KeystorePassword string }](in)
	if err != nil {
		return nil, err
	}
	v, acc, err := sess.ImportKeystore([]byte(a.Vault), a.Password, []byte(a.Keystore), a.KeystorePassword)
	if err != nil {
		return nil, err
	}
	return map[string]any{"vault": string(v), "account": acc}, nil
}

// removeImported({vault, password, address}) -> {vault}
func removeImported(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Vault, Password, Address string }](in)
	if err != nil {
		return nil, err
	}
	v, err := sess.RemoveImported([]byte(a.Vault), a.Password, a.Address)
	if err != nil {
		return nil, err
	}
	return map[string]any{"vault": string(v)}, nil
}

// exportKeystore({vault, password, chainId, account: Ref, exportPassword, kdf}) -> keystore JSON
func exportKeystore(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Vault, Password string
		ChainID         uint64 `json:"chainId"`
		Account         session.Ref
		ExportPassword  string
		KDF             string
	}](in)
	if err != nil {
		return nil, err
	}
	p, err := kdf(a.KDF)
	if err != nil {
		return nil, err
	}
	ks, err := sess.ExportKeystore([]byte(a.Vault), a.Password, a.ChainID, a.Account, a.ExportPassword, p)
	if err != nil {
		return nil, err
	}
	return string(ks), nil
}

// revealMnemonic({vault, password}) -> {mnemonic, hasPassphrase}
func revealMnemonic(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Vault, Password string }](in)
	if err != nil {
		return nil, err
	}
	m, hasPass, err := session.RevealMnemonic([]byte(a.Vault), a.Password)
	if err != nil {
		return nil, err
	}
	return map[string]any{"mnemonic": m, "hasPassphrase": hasPass}, nil
}

func importedAccounts(json.RawMessage) (any, error) { return sess.ImportedAccounts() }

type extIn struct {
	Alg       uint8
	PublicKey string `json:"publicKey"`
	Signature string
	Tx        txbuild.Request
}

func (e *extIn) pub() (pq.PublicKey, error) {
	alg, err := algOf(e.Alg)
	if err != nil {
		return pq.PublicKey{}, err
	}
	b, err := unhex(e.PublicKey)
	return pq.PublicKey{Alg: alg, Bytes: b}, err
}

// signingHash({alg, publicKey, tx}) -> "0x..." (for QR / hardware signers)
func signingHash(in json.RawMessage) (any, error) {
	a, err := parse[extIn](in)
	if err != nil {
		return nil, err
	}
	pub, err := a.pub()
	if err != nil {
		return nil, err
	}
	h, err := txbuild.SigningHash(&a.Tx, pub)
	if err != nil {
		return nil, err
	}
	return h.Hex(), nil
}

// assembleTransaction({alg, publicKey, signature, tx}) -> Result
func assembleTransaction(in json.RawMessage) (any, error) {
	a, err := parse[extIn](in)
	if err != nil {
		return nil, err
	}
	pub, err := a.pub()
	if err != nil {
		return nil, err
	}
	sig, err := unhex(a.Signature)
	if err != nil {
		return nil, err
	}
	return txbuild.Assemble(&a.Tx, pub, sig)
}

func unhex(s string) ([]byte, error) {
	b, err := hex.DecodeString(strings.TrimPrefix(s, "0x"))
	if err != nil {
		return nil, fmt.Errorf("bad hex: %v", err)
	}
	return b, nil
}

// signMessage({chainId, account: Ref, kind: "text"|"hash", message}) ->
// {alg, publicKey, address, message32, signature, precompileInput}
// text: message is UTF-8 and is hashed with pqmsg.HashText; hash: message is 0x + 64 hex.
func signMessage(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		ChainID uint64 `json:"chainId"`
		Account session.Ref
		Kind    string
		Message string
	}](in)
	if err != nil {
		return nil, err
	}
	m, err := message32(a.Kind, a.Message)
	if err != nil {
		return nil, err
	}
	k, sig, err := sess.SignMessage(a.ChainID, a.Account, m)
	if err != nil {
		return nil, err
	}
	pub := k.Public()
	return map[string]any{
		"alg": uint8(pub.Alg), "publicKey": "0x" + hex.EncodeToString(pub.Bytes), "address": k.Address().Hex(),
		"message32": "0x" + hex.EncodeToString(m[:]), "signature": "0x" + hex.EncodeToString(sig),
		"precompileInput": "0x" + hex.EncodeToString(pqmsg.PrecompileInput(uint8(pub.Alg), m, pub.Bytes, sig)),
	}, nil
}

// verifyMessage({chainId, kind, message, alg, publicKey, signature}) -> bool
func verifyMessage(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		ChainID                             uint64 `json:"chainId"`
		Kind, Message, PublicKey, Signature string
		Alg                                 uint8
	}](in)
	if err != nil {
		return nil, err
	}
	m, err := message32(a.Kind, a.Message)
	if err != nil {
		return nil, err
	}
	pubB, err := unhex(a.PublicKey)
	if err != nil {
		return nil, err
	}
	sig, err := unhex(a.Signature)
	if err != nil {
		return nil, err
	}
	if a.ChainID == 0 {
		return nil, errors.New("verifyMessage: chainId is required")
	}
	return pq.Verify(pq.PublicKey{Alg: pq.Alg(a.Alg), Bytes: pubB}, pqmsg.Domain(a.ChainID), m[:], sig), nil
}

func message32(kind, msg string) ([32]byte, error) {
	var m [32]byte
	switch kind {
	case "text", "":
		return pqmsg.HashText([]byte(msg)), nil
	case "hash":
		b, err := unhex(msg)
		if err != nil || len(b) != 32 {
			return m, errors.New("hash message must be 32 bytes of hex")
		}
		copy(m[:], b)
		return m, nil
	}
	return m, fmt.Errorf("unknown message kind %q", kind)
}
