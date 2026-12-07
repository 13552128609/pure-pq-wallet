// Command pqsigner is an offline signer for PQ Wallet's QR / text air-gap
// protocol (package airgap). Run it on a machine that is never online.
//
//	pqsigner accounts --mnemonic-file F --chain 7777 [--count 5] [--from 0]
//	    prints the pairing UR (ur:pq-accounts/...) to scan or paste into the wallet
//	pqsigner sign --mnemonic-file F [--yes] < request-parts.txt
//	    reads ur:pq-sign-request parts (one per line), shows what will be signed,
//	    asks for confirmation (unless --yes), prints the ur:pq-signature parts
//
// The BIP39 passphrase, if any, comes from env PQ_PASSPHRASE.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"math/big"
	"os"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/pqhd"
	"github.com/wanchain/pure-pq-wallet/ur"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: pqsigner accounts|sign [flags]")
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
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

func loadSeed(path string) ([]byte, error) {
	if path == "" {
		return nil, fmt.Errorf("--mnemonic-file required")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return pqhd.SeedFromMnemonic(string(b), os.Getenv("PQ_PASSPHRASE"))
}

func cmdAccounts(args []string) error {
	fs := flag.NewFlagSet("accounts", flag.ExitOnError)
	mf := fs.String("mnemonic-file", "", "file holding the BIP39 mnemonic")
	chain := fs.Uint64("chain", 0, "chainId")
	from := fs.Uint("from", 0, "first account index")
	count := fs.Uint("count", 5, "number of accounts")
	fs.Parse(args)
	seed, err := loadSeed(*mf)
	if err != nil {
		return err
	}
	b, err := airgap.ExportAccounts(seed, "pqsigner", *chain, pq.AlgSLHDSASHAKE128s, uint32(*from), uint32(*count))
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
	mf := fs.String("mnemonic-file", "", "file holding the BIP39 mnemonic")
	yes := fs.Bool("yes", false, "sign without asking (scripts and tests)")
	fs.Parse(args)
	seed, err := loadSeed(*mf)
	if err != nil {
		return err
	}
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
	sig, err := airgap.Sign(seed, r)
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
