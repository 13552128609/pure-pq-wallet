// Package pqmsg defines what pq_signMessage signs.
//
// Signatures are made under the FIPS 205 context "PQCHAIN/EVM/v1", the
// context the chain's verify precompile (0x…0901, Solidity PQVerify) checks,
// over a 32-byte message:
//
//   - text: keccak256("\x19PQ-Chain Signed Message:\n" || decimal byte length || utf8 bytes)
//     The prefix keeps a signed text from ever equalling a transaction or a
//     hash some contract would accept as an authorization.
//   - hash: an exact 32-byte value chosen by the DApp ("blind" signing; the
//     wallet warns the user because it cannot show what the hash means).
//
// Transactions use the different context "PQCHAIN/TX/v1", so a message
// signature can never be replayed as a transaction signature.
package pqmsg

import (
	"strconv"

	"golang.org/x/crypto/sha3"
)

// DomainEVM is the precompile's FIPS 205 context (core.DomainEVM on the chain).
const DomainEVM = "PQCHAIN/EVM/v1"

// TextPrefix starts every hashed text message.
const TextPrefix = "\x19PQ-Chain Signed Message:\n"

// HashText returns the 32-byte message signed for a text message.
func HashText(text []byte) [32]byte {
	h := sha3.NewLegacyKeccak256()
	h.Write([]byte(TextPrefix))
	h.Write([]byte(strconv.Itoa(len(text))))
	h.Write(text)
	var out [32]byte
	h.Sum(out[:0])
	return out
}

// PrecompileInput is the byte string a contract passes to 0x…0901:
// alg || message32 || publicKey || signature.
func PrecompileInput(alg uint8, msg [32]byte, pub, sig []byte) []byte {
	out := make([]byte, 0, 1+32+len(pub)+len(sig))
	out = append(out, alg)
	out = append(out, msg[:]...)
	out = append(out, pub...)
	return append(out, sig...)
}
