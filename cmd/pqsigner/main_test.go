package main

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testWords = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

// capture runs f with os.Stdout redirected and returns what it printed.
func capture(t *testing.T, f func() error) (string, error) {
	t.Helper()
	r, w, _ := os.Pipe()
	old := os.Stdout
	os.Stdout = w
	err := f()
	w.Close()
	os.Stdout = old
	b, _ := io.ReadAll(r)
	return string(b), err
}

func TestVaultMatchesMnemonicFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PQSIGNER_HOME", filepath.Join(dir, "home"))
	mf := filepath.Join(dir, "words.txt")
	os.WriteFile(mf, []byte(testWords+"\n"), 0o600)

	t.Setenv("PQ_SIGNER_PASSWORD", "short")
	if err := cmdInit([]string{"--mnemonic-file", mf}); err == nil || !strings.Contains(err.Error(), "8 characters") {
		t.Fatalf("short password: %v", err)
	}
	if _, err := os.Stat(vaultPath()); err == nil {
		t.Fatal("vault written despite a short password")
	}

	t.Setenv("PQ_SIGNER_PASSWORD", "signer-pass-1")
	if err := cmdInit([]string{"--mnemonic-file", mf}); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(vaultPath()); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("vault: %v %v", fi, err)
	}
	if b, _ := os.ReadFile(vaultPath()); strings.Contains(string(b), "abandon") {
		t.Fatal("vault holds the mnemonic in plaintext")
	}
	if err := cmdInit([]string{"--mnemonic-file", mf}); err == nil {
		t.Fatal("init overwrote an existing vault")
	}

	fromVault, err := capture(t, func() error { return cmdAccounts([]string{"--chain", "7777", "--count", "2"}) })
	if err != nil {
		t.Fatal(err)
	}
	fromFile, err := capture(t, func() error {
		return cmdAccounts([]string{"--mnemonic-file", mf, "--chain", "7777", "--count", "2"})
	})
	if err != nil {
		t.Fatal(err)
	}
	if fromVault == "" || fromVault != fromFile {
		t.Fatalf("vault and mnemonic file disagree:\n%s\n%s", fromVault, fromFile)
	}

	t.Setenv("PQ_SIGNER_PASSWORD", "wrong-pass-1")
	if _, err := capture(t, func() error { return cmdAccounts([]string{"--chain", "7777"}) }); err == nil {
		t.Fatal("wrong password accepted")
	}
}

func TestNoVault(t *testing.T) {
	t.Setenv("PQSIGNER_HOME", t.TempDir())
	t.Setenv("PQ_SIGNER_PASSWORD", "signer-pass-1")
	_, err := capture(t, func() error { return cmdAccounts([]string{"--chain", "7777"}) })
	if err == nil || !strings.Contains(err.Error(), "pqsigner init") {
		t.Fatalf("missing vault: %v", err)
	}
}
