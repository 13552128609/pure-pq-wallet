// Package txbuild turns a JSON transaction request into a PQ-Chain
// transaction, and signs it or attaches an externally made signature.
package txbuild

import (
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum/common"
	"github.com/wanchain/pure-pq-chain/core/types"
	"github.com/wanchain/pure-pq-chain/crypto/pq"
)

// Request is an unsigned transaction. Numbers are decimal or 0x-hex strings.
type Request struct {
	ChainID  string `json:"chainId"`
	Nonce    string `json:"nonce"`
	GasPrice string `json:"gasPrice"`
	Gas      string `json:"gas"`
	To       string `json:"to,omitempty"` // empty = contract creation
	Value    string `json:"value,omitempty"`
	Data     string `json:"data,omitempty"`
}

// Result describes a signed transaction.
type Result struct {
	Raw  string `json:"raw"`
	Hash string `json:"hash"`
	From string `json:"from"`
	Size int    `json:"size"`
}

func num(s, name string, required bool) (*big.Int, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		if required {
			return nil, fmt.Errorf("txbuild: %s required", name)
		}
		return new(big.Int), nil
	}
	b, ok := new(big.Int).SetString(s, 0)
	if !ok || b.Sign() < 0 {
		return nil, fmt.Errorf("txbuild: bad %s %q", name, s)
	}
	return b, nil
}

func u64(s, name string) (uint64, error) {
	b, err := num(s, name, true)
	if err != nil {
		return 0, err
	}
	if !b.IsUint64() {
		return 0, fmt.Errorf("txbuild: %s out of range", name)
	}
	return b.Uint64(), nil
}

// TxData converts r into consensus TxData without key fields.
func (r *Request) TxData() (types.TxData, error) {
	var d types.TxData
	var err error
	if d.ChainID, err = num(r.ChainID, "chainId", true); err != nil {
		return d, err
	}
	if d.ChainID.Sign() == 0 {
		return d, errors.New("txbuild: chainId must be > 0")
	}
	if d.Nonce, err = u64(r.Nonce, "nonce"); err != nil {
		return d, err
	}
	if d.GasPrice, err = num(r.GasPrice, "gasPrice", true); err != nil {
		return d, err
	}
	if d.Gas, err = u64(r.Gas, "gas"); err != nil {
		return d, err
	}
	if d.Value, err = num(r.Value, "value", false); err != nil {
		return d, err
	}
	if r.To != "" {
		if !common.IsHexAddress(r.To) {
			return d, fmt.Errorf("txbuild: bad to address %q", r.To)
		}
		a := common.HexToAddress(r.To)
		d.To = &a
	}
	if r.Data != "" && r.Data != "0x" {
		s := strings.TrimPrefix(r.Data, "0x")
		if d.Data, err = hex.DecodeString(s); err != nil {
			return d, fmt.Errorf("txbuild: bad data: %v", err)
		}
	}
	return d, nil
}

// Sign signs r with k.
func Sign(r *Request, k *pq.PrivateKey) (*Result, error) {
	d, err := r.TxData()
	if err != nil {
		return nil, err
	}
	tx, err := types.SignTx(types.NewTx(d), k)
	if err != nil {
		return nil, err
	}
	return result(tx)
}

// SigningHash returns the hash an external signer (QR / hardware) must sign
// under domain pq.DomainTx for r sent from pub.
func SigningHash(r *Request, pub pq.PublicKey) (common.Hash, error) {
	d, err := r.TxData()
	if err != nil {
		return common.Hash{}, err
	}
	if err := pub.Validate(); err != nil {
		return common.Hash{}, err
	}
	d.Alg, d.PubKey = uint8(pub.Alg), pub.Bytes
	return types.NewTx(d).SigningHash(), nil
}

// Assemble attaches an externally made signature and verifies it.
func Assemble(r *Request, pub pq.PublicKey, sig []byte) (*Result, error) {
	d, err := r.TxData()
	if err != nil {
		return nil, err
	}
	if err := pub.Validate(); err != nil {
		return nil, err
	}
	d.Alg, d.PubKey, d.Sig = uint8(pub.Alg), pub.Bytes, sig
	tx := types.NewTx(d)
	if _, err := tx.Verify(d.ChainID); err != nil {
		return nil, fmt.Errorf("txbuild: signature does not verify: %w", err)
	}
	return result(tx)
}

func result(tx *types.Transaction) (*Result, error) {
	raw, err := tx.MarshalBinary()
	if err != nil {
		return nil, err
	}
	return &Result{Raw: "0x" + hex.EncodeToString(raw), Hash: tx.Hash().Hex(), From: tx.From().Hex(), Size: int(tx.Size())}, nil
}
