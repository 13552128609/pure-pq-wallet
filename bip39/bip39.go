// Package bip39 implements BIP39 mnemonics (English wordlist only):
// entropy <-> mnemonic with checksum, and mnemonic + passphrase -> 64-byte seed.
//
// Spec: https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki
package bip39

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/sha512"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"strings"

	"golang.org/x/text/unicode/norm"
)

//go:embed english.txt
var englishTxt string

var (
	wordList  []string
	wordIndex map[string]int
)

func init() {
	wordList = strings.Split(strings.TrimSuffix(englishTxt, "\n"), "\n")
	if len(wordList) != 2048 {
		panic("bip39: english wordlist must have 2048 words")
	}
	wordIndex = make(map[string]int, len(wordList))
	for i, w := range wordList {
		wordIndex[w] = i
	}
}

// SeedSize is the length of a BIP39 seed in bytes.
const SeedSize = 64

var (
	ErrEntropySize   = errors.New("bip39: entropy must be 16, 20, 24, 28 or 32 bytes")
	ErrWordCount     = errors.New("bip39: mnemonic must have 12, 15, 18, 21 or 24 words")
	ErrUnknownWord   = errors.New("bip39: word not in the English wordlist")
	ErrInvalidChecks = errors.New("bip39: checksum mismatch")
)

// WordList returns a copy of the English wordlist.
func WordList() []string { return append([]string(nil), wordList...) }

// NewMnemonic encodes entropy (16..32 bytes, a multiple of 4) as a mnemonic.
func NewMnemonic(entropy []byte) (string, error) {
	n := len(entropy)
	if n < 16 || n > 32 || n%4 != 0 {
		return "", ErrEntropySize
	}
	csBits := n / 4 // ENT/32
	h := sha256.Sum256(entropy)
	// bits = entropy || first csBits of hash
	bits := make([]byte, n+1)
	copy(bits, entropy)
	bits[n] = h[0]
	words := (n*8 + csBits) / 11
	out := make([]string, words)
	for i := 0; i < words; i++ {
		idx := 0
		for b := 0; b < 11; b++ {
			pos := i*11 + b
			bit := (bits[pos/8] >> (7 - uint(pos%8))) & 1
			idx = idx<<1 | int(bit)
		}
		out[i] = wordList[idx]
	}
	return strings.Join(out, " "), nil
}

// Normalize lowercases the mnemonic and collapses whitespace to single spaces.
// It is what a wallet applies to user input before validation; Seed itself
// uses its argument exactly as given (after NFKD), as BIP39 requires.
func Normalize(mnemonic string) string {
	return strings.Join(strings.Fields(strings.ToLower(norm.NFKD.String(mnemonic))), " ")
}

// EntropyFromMnemonic decodes a mnemonic and verifies its checksum.
// Words must be separated by single spaces (see Normalize).
func EntropyFromMnemonic(mnemonic string) ([]byte, error) {
	words := strings.Split(mnemonic, " ")
	switch len(words) {
	case 12, 15, 18, 21, 24:
	default:
		return nil, ErrWordCount
	}
	totalBits := len(words) * 11
	csBits := totalBits / 33
	entBytes := (totalBits - csBits) / 8
	bits := make([]byte, (totalBits+7)/8)
	for i, w := range words {
		idx, ok := wordIndex[w]
		if !ok {
			return nil, fmt.Errorf("%w: word %d", ErrUnknownWord, i+1)
		}
		for b := 0; b < 11; b++ {
			if idx&(1<<(10-uint(b))) != 0 {
				pos := i*11 + b
				bits[pos/8] |= 1 << (7 - uint(pos%8))
			}
		}
	}
	entropy := bits[:entBytes]
	h := sha256.Sum256(entropy)
	mask := byte(0xff << (8 - uint(csBits)))
	if bits[entBytes]&mask != h[0]&mask {
		return nil, ErrInvalidChecks
	}
	return append([]byte(nil), entropy...), nil
}

// Valid reports whether mnemonic is a well-formed English BIP39 mnemonic.
func Valid(mnemonic string) bool {
	_, err := EntropyFromMnemonic(mnemonic)
	return err == nil
}

// Seed returns PBKDF2-HMAC-SHA512(NFKD(mnemonic), "mnemonic"+NFKD(passphrase), 2048, 64).
// It does not validate the mnemonic; callers that accept user input should
// call EntropyFromMnemonic first.
func Seed(mnemonic, passphrase string) []byte {
	pw := norm.NFKD.String(mnemonic)
	salt := "mnemonic" + norm.NFKD.String(passphrase)
	seed, err := pbkdf2.Key(sha512.New, pw, []byte(salt), 2048, SeedSize)
	if err != nil {
		// Only possible in FIPS-140 mode with short keys; BIP39 cannot run there.
		panic("bip39: pbkdf2: " + err.Error())
	}
	return seed
}

// Generate returns a new mnemonic of n words (12, 15, 18, 21 or 24) from the
// entropy source r; pass crypto/rand.Reader.
func Generate(n int, r io.Reader) (string, error) {
	if n < 12 || n > 24 || n%3 != 0 {
		return "", ErrWordCount
	}
	entropy := make([]byte, n/3*4)
	defer clear(entropy)
	if _, err := io.ReadFull(r, entropy); err != nil {
		return "", err
	}
	return NewMnemonic(entropy)
}
