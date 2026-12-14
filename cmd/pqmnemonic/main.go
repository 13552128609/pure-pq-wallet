// Command pqmnemonic generates a new BIP39 mnemonic on this machine, from the
// operating system's random number generator, for PQ Wallet, pqsigner and
// pqwallet-host. Run it on the machine that will hold the keys (for an offline
// signer: the offline machine).
//
//	pqmnemonic [--words 24] [--out FILE] [--chain 7777 [--count 3]]
//
// With --out the mnemonic goes into FILE (mode 0600, never overwritten), ready
// for `pqsigner init --mnemonic-file FILE` or `pqwallet-host init`; otherwise
// it is printed. --chain also prints the first account addresses so the
// written-down words can be checked against a wallet later.
package main

import (
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/bip39"
	"github.com/wanchain/pure-pq-wallet/pqhd"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "pqmnemonic:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("pqmnemonic", flag.ExitOnError)
	words := fs.Int("words", 24, "number of words: 12, 15, 18, 21 or 24")
	out := fs.String("out", "", "write the mnemonic to this new file (mode 0600) instead of printing it")
	chain := fs.Uint64("chain", 0, "also print account addresses on this chainId (e.g. 7777)")
	count := fs.Uint("count", 3, "number of addresses to print with --chain")
	fs.Parse(args)

	m, err := generate(*words)
	if err != nil {
		return err
	}
	if *out != "" {
		f, err := os.OpenFile(*out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		if _, err := f.WriteString(m + "\n"); err != nil {
			f.Close()
			return err
		}
		if err := f.Close(); err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "wrote a %d-word mnemonic to %s (mode 0600)\n", *words, *out)
	} else {
		fmt.Println(m)
	}
	if *chain != 0 {
		seed, err := pqhd.SeedFromMnemonic(m, os.Getenv("PQ_PASSPHRASE"))
		if err != nil {
			return err
		}
		for i := uint32(0); i < uint32(*count); i++ {
			k, err := pqhd.DeriveAccount(seed, *chain, pq.Default, i)
			if err != nil {
				return err
			}
			fmt.Fprintf(os.Stderr, "account #%d on chain %d: %s\n", i, *chain, k.Public().Address().Hex())
		}
	}
	fmt.Fprintln(os.Stderr, "write the words down on paper; they are the only way to restore these accounts.")
	return nil
}

// generate returns a fresh mnemonic of n words from crypto/rand.
func generate(n int) (string, error) {
	if n < 12 || n > 24 || n%3 != 0 {
		return "", errors.New("--words must be 12, 15, 18, 21 or 24")
	}
	entropy := make([]byte, n/3*4)
	if _, err := rand.Read(entropy); err != nil {
		return "", err
	}
	defer clear(entropy)
	m, err := bip39.NewMnemonic(entropy)
	if err != nil {
		return "", err
	}
	if !bip39.Valid(m) || len(strings.Fields(m)) != n {
		return "", errors.New("internal error: generated mnemonic does not validate")
	}
	return m, nil
}
