//go:build js && wasm

package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"sync"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/pqmsg"
	"github.com/wanchain/pure-pq-wallet/txbuild"
	"github.com/wanchain/pure-pq-wallet/ur"
)

var (
	decMu    sync.Mutex
	decoders = map[int]*ur.Decoder{}
	decNext  = 1
)

func init() {
	extra := map[string]any{
		"urDecoderNew":        wrap(urDecoderNew),
		"urReceive":           wrap(urReceive),
		"airgapParseAccounts": wrap(airgapParseAccounts),
		"airgapTxRequest":     wrap(airgapTxRequest),
		"airgapMsgRequest":    wrap(airgapMsgRequest),
		"airgapAssembleTx":    wrap(airgapAssembleTx),
		"airgapAssembleMsg":   wrap(airgapAssembleMsg),
		"airgapExport":        wrap(airgapExport),
		"airgapInspect":       wrap(airgapInspect),
		"airgapSign":          wrap(airgapSign),
	}
	for k, v := range extra {
		extraAPI[k] = v
	}
}

// urDecoderNew({type}) -> id
func urDecoderNew(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Type string }](in)
	if err != nil {
		return nil, err
	}
	decMu.Lock()
	defer decMu.Unlock()
	if len(decoders) > 32 {
		decoders = map[int]*ur.Decoder{} // abandoned scans
	}
	id := decNext
	decNext++
	decoders[id] = ur.NewDecoder(a.Type)
	return id, nil
}

// urReceive({id, part}) -> {done, solved, total, payload?}
func urReceive(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		ID   int
		Part string
	}](in)
	if err != nil {
		return nil, err
	}
	decMu.Lock()
	d := decoders[a.ID]
	decMu.Unlock()
	if d == nil {
		return nil, errors.New("unknown decoder")
	}
	done, err := d.Receive(a.Part)
	if err != nil {
		return nil, err
	}
	solved, total := d.Progress()
	out := map[string]any{"done": done, "solved": solved, "total": total}
	if done {
		out["payload"] = "0x" + hex.EncodeToString(d.Result())
		decMu.Lock()
		delete(decoders, a.ID)
		decMu.Unlock()
	}
	return out, nil
}

// airgapParseAccounts({payload}) -> {fingerprint, device, accounts}
func airgapParseAccounts(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Payload string }](in)
	if err != nil {
		return nil, err
	}
	b, err := unhex(a.Payload)
	if err != nil {
		return nil, err
	}
	meta, accs, err := airgap.ParseAccounts(b)
	if err != nil {
		return nil, err
	}
	return map[string]any{"fingerprint": hex.EncodeToString(meta.Fingerprint), "device": meta.Device, "accounts": accs}, nil
}

type acctIn struct {
	Path      string `json:"path"`
	ChainID   uint64 `json:"chainId"`
	Index     uint32 `json:"index"`
	Alg       uint8  `json:"alg"`
	PublicKey string `json:"publicKey"`
	Address   string `json:"address"`
}

func (a acctIn) parsed() (airgap.ParsedAccount, []byte, error) {
	pub, err := unhex(a.PublicKey)
	return airgap.ParsedAccount{Path: a.Path, ChainID: a.ChainID, Index: a.Index, Alg: a.Alg, PublicKey: a.PublicKey, Address: a.Address}, pub, err
}

// airgapTxRequest({account, origin, tx}) -> {id, parts}
func airgapTxRequest(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Account acctIn
		Origin  string
		Tx      txbuild.Request
	}](in)
	if err != nil {
		return nil, err
	}
	acc, pub, err := a.Account.parsed()
	if err != nil {
		return nil, err
	}
	b, id, err := airgap.NewTxRequest(acc, pub, a.Origin, a.Tx)
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": hex.EncodeToString(id), "payload": "0x" + hex.EncodeToString(b),
		"parts": airgap.Parts(airgap.TypeRequest, b, airgap.FragRequest, 5)}, nil
}

// airgapMsgRequest({account, origin, msgKind, message}) -> {id, parts}
func airgapMsgRequest(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Account                  acctIn
		Origin, MsgKind, Message string
	}](in)
	if err != nil {
		return nil, err
	}
	acc, pub, err := a.Account.parsed()
	if err != nil {
		return nil, err
	}
	b, id, err := airgap.NewMsgRequest(acc, pub, a.Origin, a.MsgKind, a.Message)
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": hex.EncodeToString(id), "payload": "0x" + hex.EncodeToString(b),
		"parts": airgap.Parts(airgap.TypeRequest, b, airgap.FragRequest, 5)}, nil
}

func sigFor(payloadHex, idHex string) (*airgap.Signature, error) {
	b, err := unhex(payloadHex)
	if err != nil {
		return nil, err
	}
	id, err := unhex(idHex)
	if err != nil {
		return nil, err
	}
	return airgap.ParseSignature(b, id)
}

// airgapAssembleTx({account, tx, id, payload}) -> txbuild.Result (signature verified)
func airgapAssembleTx(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Account     acctIn
		Tx          txbuild.Request
		ID, Payload string
	}](in)
	if err != nil {
		return nil, err
	}
	_, pub, err := a.Account.parsed()
	if err != nil {
		return nil, err
	}
	s, err := sigFor(a.Payload, a.ID)
	if err != nil {
		return nil, err
	}
	return txbuild.Assemble(&a.Tx, pq.PublicKey{Alg: pq.Alg(a.Account.Alg), Bytes: pub}, s.Signature)
}

// airgapAssembleMsg({account, msgKind, message, id, payload}) -> same shape as signMessage
func airgapAssembleMsg(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		Account                       acctIn
		MsgKind, Message, ID, Payload string
	}](in)
	if err != nil {
		return nil, err
	}
	acc, pubB, err := a.Account.parsed()
	if err != nil {
		return nil, err
	}
	s, err := sigFor(a.Payload, a.ID)
	if err != nil {
		return nil, err
	}
	m, err := airgap.MessageHash(a.MsgKind, a.Message)
	if err != nil {
		return nil, err
	}
	dom, err := airgap.MessageDomain(acc.Path)
	if err != nil {
		return nil, err
	}
	pub := pq.PublicKey{Alg: pq.Alg(a.Account.Alg), Bytes: pubB}
	if !pq.Verify(pub, dom, m[:], s.Signature) {
		return nil, errors.New("signature does not verify")
	}
	return map[string]any{
		"alg": a.Account.Alg, "publicKey": "0x" + hex.EncodeToString(pubB), "address": pub.Address().Hex(),
		"message32": "0x" + hex.EncodeToString(m[:]), "signature": "0x" + hex.EncodeToString(s.Signature),
		"precompileInput": "0x" + hex.EncodeToString(pqmsg.PrecompileInput(a.Account.Alg, m, pubB, s.Signature)),
	}, nil
}

// ---- signer page ----

// airgapExport({chainId, from, count, device}) -> {parts}
func airgapExport(in json.RawMessage) (any, error) {
	a, err := parse[struct {
		ChainID     uint64 `json:"chainId"`
		From, Count uint32
		Device      string
	}](in)
	if err != nil {
		return nil, err
	}
	if a.Count == 0 || a.Count > 20 {
		return nil, errors.New("count must be 1..20")
	}
	b, err := sess.ExportAirgapAccounts(a.Device, a.ChainID, a.From, a.Count)
	if err != nil {
		return nil, err
	}
	return map[string]any{"parts": airgap.Parts(airgap.TypeAccounts, b, airgap.FragAccounts, 3)}, nil
}

// airgapInspect({payload}) -> what the signer shows before signing
func airgapInspect(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Payload string }](in)
	if err != nil {
		return nil, err
	}
	b, err := unhex(a.Payload)
	if err != nil {
		return nil, err
	}
	r, err := airgap.ParseRequest(b)
	if err != nil {
		return nil, err
	}
	pub := pq.PublicKey{Alg: pq.Alg(r.Alg), Bytes: r.PublicKey}
	out := map[string]any{"kind": r.Kind, "origin": r.Origin, "path": r.Path, "address": pub.Address().Hex()}
	if r.Kind == airgap.KindTx {
		d, _ := r.Tx.TxData()
		fee := new(big.Int).Mul(new(big.Int).SetUint64(d.Gas), d.GasPrice)
		to := ""
		if d.To != nil {
			to = d.To.Hex()
		}
		out["tx"] = map[string]any{"chainId": d.ChainID.String(), "nonce": d.Nonce, "to": to, "value": d.Value.String(),
			"gas": d.Gas, "gasPrice": d.GasPrice.String(), "maxFee": fee.String(), "dataBytes": len(d.Data),
			"selector": selector(d.Data)}
	} else {
		out["msgKind"], out["message"] = r.MsgKind, r.Message
	}
	return out, nil
}

func selector(data []byte) string {
	if len(data) < 4 {
		return ""
	}
	return fmt.Sprintf("0x%x", data[:4])
}

// airgapSign({payload}) -> {parts}
func airgapSign(in json.RawMessage) (any, error) {
	a, err := parse[struct{ Payload string }](in)
	if err != nil {
		return nil, err
	}
	b, err := unhex(a.Payload)
	if err != nil {
		return nil, err
	}
	r, err := airgap.ParseRequest(b)
	if err != nil {
		return nil, err
	}
	sig, err := sess.SignAirgap(r)
	if err != nil {
		return nil, err
	}
	return map[string]any{"parts": airgap.Parts(airgap.TypeSignature, sig, airgap.FragSignature, 10)}, nil
}
