// Command pqsigner is an offline signer for PQ Wallet's QR / text air-gap
// protocol (package airgap). Run it on a machine that is never online.
//
//	pqsigner init --generate [--words 24]   or   pqsigner init --mnemonic-file F
//	    generates a mnemonic (shown once on the terminal, never written in
//	    plaintext) or reads F, and encrypts it into the signer's vault (Argon2id + AES-256-GCM,
//	    the same format as the wallet and the web signer); delete F afterwards
//	pqsigner accounts --chain 7777 [--count 5] [--from 0]
//	    prints the pairing UR (ur:pq-accounts/...) to scan or paste into the wallet
//	pqsigner sign [--yes] < request-parts.txt
//	    reads ur:pq-sign-request parts (one per line), shows what will be signed,
//	    asks for confirmation (unless --yes), prints the ur:pq-signature parts
//
// accounts and sign unlock the vault with the signer password, asked on the
// terminal without echo (or taken from env PQ_SIGNER_PASSWORD). The vault is
// $PQSIGNER_HOME/vault.json, by default ~/.config/pqsigner/vault.json.
//
// Both also still accept --mnemonic-file F to read a plaintext mnemonic
// instead of the vault (scripts and tests); its BIP39 passphrase, if any,
// comes from env PQ_PASSPHRASE.
package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/internal/newmnemonic"
	"github.com/wanchain/pure-pq-wallet/internal/termpw"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/session"
	"github.com/wanchain/pure-pq-wallet/ur"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: pqsigner init|accounts|sign [flags]")
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "init":
		err = cmdInit(os.Args[2:])
	case "accounts":
		err = cmdAccounts(os.Args[2:])
	case "sign":
		err = cmdSign(os.Args[2:])
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "pqsigner:", err)
		os.Exit(1)
	}
}

func home() string {
	if h := os.Getenv("PQSIGNER_HOME"); h != "" {
		return h
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		cfg = "."
	}
	return filepath.Join(cfg, "pqsigner")
}

func vaultPath() string { return filepath.Join(home(), "vault.json") }

func cmdInit(args []string) error {
	fs := flag.NewFlagSet("init", flag.ExitOnError)
	mf := fs.String("mnemonic-file", "", "file holding the BIP39 mnemonic (delete it afterwards)")
	gen := fs.Bool("generate", false, "generate a new mnemonic, show it once on the terminal; no plaintext file")
	words := fs.Int("words", 24, "with --generate: 12, 15, 18, 21 or 24 words")
	fs.Parse(args)
	if _, err := os.Stat(vaultPath()); err == nil {
		return fmt.Errorf("%s already exists", vaultPath())
	}
	m, err := newmnemonic.Get(*mf, *gen, *words)
	if err != nil {
		return err
	}
	if _, err := pqhd.SeedFromMnemonic(string(m), os.Getenv("PQ_PASSPHRASE")); err != nil {
		return err
	}
	pw := os.Getenv("PQ_SIGNER_PASSWORD")
	if pw == "" {
		if pw, err = termpw.New(os.Stdin, "new signer password (not shown): "); err != nil {
			return err
		}
	}
	if len(pw) < 8 {
		return errors.New("password must be at least 8 characters")
	}
	v, err := session.NewVault(string(m), os.Getenv("PQ_PASSPHRASE"), pw, pq.StandardKDF)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(home(), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(vaultPath(), v, 0o600); err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "vault written to", vaultPath())
	if *mf != "" {
		fmt.Fprintln(os.Stderr, "now delete the mnemonic file, e.g. shred -u", *mf)
	}
	return nil
}

// signer is what accounts and sign need.
type signer interface {
	ExportAirgapAccounts(device string, chainID uint64, from, count uint32) ([]byte, error)
	SignAirgap(r *airgap.Request) ([]byte, error)
	Lock()
}

// seedSigner signs from a plaintext mnemonic file (--mnemonic-file).
type seedSigner struct{ seed []byte }

func (s *seedSigner) ExportAirgapAccounts(device string, chainID uint64, from, count uint32) ([]byte, error) {
	return airgap.ExportAccounts(s.seed, device, chainID, pq.Default, from, count)
}
func (s *seedSigner) SignAirgap(r *airgap.Request) ([]byte, error) { return airgap.Sign(s.seed, r) }
func (s *seedSigner) Lock()                                        { clear(s.seed) }

// openSigner unlocks the vault (default) or reads a plaintext mnemonic file.
func openSigner(mnemonicFile string) (signer, error) {
	if mnemonicFile != "" {
		b, err := os.ReadFile(mnemonicFile)
		if err != nil {
			return nil, err
		}
		seed, err := pqhd.SeedFromMnemonic(string(b), os.Getenv("PQ_PASSPHRASE"))
		if err != nil {
			return nil, err
		}
		return &seedSigner{seed}, nil
	}
	v, err := os.ReadFile(vaultPath())
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("no vault at %s: run 'pqsigner init --mnemonic-file F' first", vaultPath())
	}
	if err != nil {
		return nil, err
	}
	pw := os.Getenv("PQ_SIGNER_PASSWORD")
	if pw == "" {
		// stdin may carry the request, so ask on the terminal itself.
		tty, err := os.Open("/dev/tty")
		if err != nil {
			return nil, errors.New("no terminal to ask the signer password on; set PQ_SIGNER_PASSWORD")
		}
		defer tty.Close()
		if pw, err = termpw.Ask(tty, "signer password (not shown): "); err != nil {
			return nil, err
		}
	}
	s := new(session.Session)
	if err := s.Unlock(v, pw); err != nil {
		return nil, err
	}
	return s, nil
}

func cmdAccounts(args []string) error {
	fs := flag.NewFlagSet("accounts", flag.ExitOnError)
	mf := fs.String("mnemonic-file", "", "read this plaintext mnemonic instead of the vault")
	chain := fs.Uint64("chain", 0, "chainId")
	from := fs.Uint("from", 0, "first account index")
	count := fs.Uint("count", 5, "number of accounts")
	fs.Parse(args)
	if *chain == 0 {
		return errors.New("--chain required")
	}
	s, err := openSigner(*mf)
	if err != nil {
		return err
	}
	defer s.Lock()
	b, err := s.ExportAirgapAccounts("pqsigner", *chain, uint32(*from), uint32(*count))
	if err != nil {
		return err
	}
	for _, p := range airgap.Parts(airgap.TypeAccounts, b, airgap.FragAccounts, 3) {
		fmt.Println(p)
	}
	return nil
}

func cmdSign(args []string) error {
	fs := flag.NewFlagSet("sign", flag.ExitOnError)
	mf := fs.String("mnemonic-file", "", "read this plaintext mnemonic instead of the vault")
	yes := fs.Bool("yes", false, "sign without asking (scripts and tests)")
	fs.Parse(args)
	var err error
	d := ur.NewDecoder(airgap.TypeRequest)
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	done := false
	for !done && sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if done, err = d.Receive(line); err != nil {
			return err
		}
	}
	if !done {
		return fmt.Errorf("request incomplete")
	}
	r, err := airgap.ParseRequest(d.Result())
	if err != nil {
		return err
	}
	describe(r)
	if !*yes {
		fmt.Fprint(os.Stderr, "sign? [y/N] ")
		tty, err := os.Open("/dev/tty")
		if err != nil {
			return fmt.Errorf("no terminal to confirm on; use --yes")
		}
		ans, _ := bufio.NewReader(tty).ReadString('\n')
		if strings.TrimSpace(strings.ToLower(ans)) != "y" {
			return fmt.Errorf("not signed")
		}
	}
	s, err := openSigner(*mf)
	if err != nil {
		return err
	}
	defer s.Lock()
	sig, err := s.SignAirgap(r)
	if err != nil {
		return err
	}
	for _, p := range airgap.Parts(airgap.TypeSignature, sig, airgap.FragSignature, 10) {
		fmt.Println(p)
	}
	return nil
}

func describe(r *airgap.Request) {
	w := os.Stderr
	pub := pq.PublicKey{Alg: pq.Alg(r.Alg), Bytes: r.PublicKey}
	fmt.Fprintf(w, "request from: %s\naccount:      %s  (%s)\n", r.Origin, pub.Address().Hex(), r.Path)
	switch r.Kind {
	case airgap.KindTx:
		t := r.Tx
		to := t.To
		if to == "" {
			to = "(contract creation)"
		}
		gas, _ := new(big.Int).SetString(t.Gas, 0)
		price, _ := new(big.Int).SetString(t.GasPrice, 0)
		fee := new(big.Int)
		if gas != nil && price != nil {
			fee.Mul(gas, price)
		}
		fmt.Fprintf(w, "transaction:  chainId %s, nonce %s\n  to:         %s\n  value:      %s wei\n  max fee:    %s wei (gas %s × %s)\n  data:       %d bytes\n",
			t.ChainID, t.Nonce, to, orZero(t.Value), fee, t.Gas, t.GasPrice, max(0, (len(t.Data)-2)/2))
	case airgap.KindMsg:
		if dom, err := airgap.MessageDomain(r.Path); err == nil {
			fmt.Fprintf(w, "signing domain: %s (valid only on this chain)\n", dom)
		}
		if r.MsgKind == "hash" {
			fmt.Fprintf(w, "BLIND hash signature (cannot be displayed meaningfully): %s\n", r.Message)
		} else {
			fmt.Fprintf(w, "message:\n%s\n", r.Message)
		}
	}
}

func orZero(s string) string {
	if s == "" {
		return "0"
	}
	return s
}
