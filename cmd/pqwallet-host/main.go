// Command pqwallet-host is PQ Wallet's native signing helper (Native
// Messaging host "org.wanchain.pqwallet"). It keeps its own encrypted vault
// on disk, outside the browser profile, and signs with native-speed SLH-DSA.
// It speaks the same request/signature payloads as the offline QR signer
// (package airgap), so the browser never sees its keys; every signature is
// approved in the extension's confirmation window first.
//
//	pqwallet-host init --mnemonic-file F            create the vault (password from PQ_HOST_PASSWORD or prompt)
//	pqwallet-host install --chrome-extension-id ID  register the host for Chrome/Chromium/Firefox (user level)
//	                      [--manifest-dir DIR]      ... or write the manifest into DIR only (tests)
//	pqwallet-host                                   (started by the browser) native messaging loop
//
// Files live in $PQWALLET_HOST_HOME (default ~/.config/pqwallet-host).
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/wanchain/pure-pq-chain/crypto/pq"
	"github.com/wanchain/pure-pq-wallet/airgap"
	"github.com/wanchain/pure-pq-wallet/session"
)

const (
	hostName   = "org.wanchain.pqwallet"
	geckoID    = "pqwallet@wanchain.org"
	version    = "0.7.0"
	maxMessage = 1 << 20 // the browser's limit for messages from the host
)

func home() string {
	if h := os.Getenv("PQWALLET_HOST_HOME"); h != "" {
		return h
	}
	d, _ := os.UserConfigDir()
	return filepath.Join(d, "pqwallet-host")
}

func vaultPath() string { return filepath.Join(home(), "vault.json") }

func main() {
	log.SetFlags(0)
	log.SetPrefix("pqwallet-host: ")
	// Browsers start the host with the caller's origin as an argument.
	if len(os.Args) < 2 || strings.HasPrefix(os.Args[1], "chrome-extension://") || strings.HasSuffix(os.Args[1], ".json") || os.Args[1] == geckoID {
		if err := serve(os.Stdin, os.Stdout); err != nil && !errors.Is(err, io.EOF) {
			log.Fatal(err)
		}
		return
	}
	var err error
	switch os.Args[1] {
	case "init":
		err = cmdInit(os.Args[2:])
	case "install":
		err = cmdInstall(os.Args[2:])
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil {
		log.Fatal(err)
	}
}

func cmdInit(args []string) error {
	fs := flag.NewFlagSet("init", flag.ExitOnError)
	mf := fs.String("mnemonic-file", "", "BIP39 mnemonic file")
	fs.Parse(args)
	if _, err := os.Stat(vaultPath()); err == nil {
		return fmt.Errorf("%s already exists", vaultPath())
	}
	m, err := os.ReadFile(*mf)
	if err != nil {
		return err
	}
	pw := os.Getenv("PQ_HOST_PASSWORD")
	if pw == "" {
		if pw, err = askNewPassword(); err != nil {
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
	fmt.Println("vault written to", vaultPath())
	return nil
}

// askNewPassword asks for the helper password on the terminal without echo,
// twice. When stdin is not a terminal it reads one plain line instead.
func askNewPassword() (string, error) {
	fmt.Fprint(os.Stderr, "new helper password (not shown): ")
	pw, tty, err := readSecret(os.Stdin)
	if err != nil {
		return "", err
	}
	if !tty {
		return readLine(os.Stdin)
	}
	fmt.Fprint(os.Stderr, "repeat the password: ")
	again, _, err := readSecret(os.Stdin)
	if err != nil {
		return "", err
	}
	if again != pw {
		return "", errors.New("the two passwords do not match")
	}
	return pw, nil
}

// readLine reads one line from f byte by byte (no buffering past the newline).
func readLine(f *os.File) (string, error) {
	var b []byte
	one := make([]byte, 1)
	for {
		n, err := f.Read(one)
		if n == 1 {
			if one[0] == '\n' {
				break
			}
			b = append(b, one[0])
		}
		if err != nil {
			if err == io.EOF && len(b) > 0 {
				break
			}
			return "", err
		}
	}
	return strings.TrimSpace(string(b)), nil
}

func cmdInstall(args []string) error {
	fs := flag.NewFlagSet("install", flag.ExitOnError)
	extID := fs.String("chrome-extension-id", "", "PQ Wallet's Chrome extension id")
	dir := fs.String("manifest-dir", "", "write the Chrome manifest only into this directory")
	fs.Parse(args)
	self, err := os.Executable()
	if err != nil {
		return err
	}
	self, _ = filepath.Abs(self)
	chrome := map[string]any{"name": hostName, "description": "PQ Wallet native signing helper", "path": self, "type": "stdio",
		"allowed_origins": []string{"chrome-extension://" + *extID + "/"}}
	firefox := map[string]any{"name": hostName, "description": "PQ Wallet native signing helper", "path": self, "type": "stdio",
		"allowed_extensions": []string{geckoID}}
	write := func(d string, m map[string]any) error {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return err
		}
		b, _ := json.MarshalIndent(m, "", "  ")
		p := filepath.Join(d, hostName+".json")
		fmt.Println("wrote", p)
		return os.WriteFile(p, b, 0o644)
	}
	if *dir != "" {
		return write(*dir, chrome)
	}
	if *extID == "" {
		return errors.New("--chrome-extension-id required")
	}
	cfg, _ := os.UserConfigDir()
	h, _ := os.UserHomeDir()
	for _, d := range []string{filepath.Join(cfg, "google-chrome", "NativeMessagingHosts"), filepath.Join(cfg, "chromium", "NativeMessagingHosts")} {
		if err := write(d, chrome); err != nil {
			return err
		}
	}
	return write(filepath.Join(h, ".mozilla", "native-messaging-hosts"), firefox)
}

// ---- native messaging loop ----

type request struct {
	ID       int    `json:"id"`
	Method   string `json:"method"`
	Password string `json:"password,omitempty"`
	ChainID  uint64 `json:"chainId,omitempty"`
	From     uint32 `json:"from,omitempty"`
	Count    uint32 `json:"count,omitempty"`
	Payload  string `json:"payload,omitempty"`
}

func serve(in io.Reader, out io.Writer) error {
	var sess session.Session
	defer sess.Lock()
	r := bufio.NewReader(in)
	for {
		var n uint32
		if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
			return err
		}
		if n > maxMessage {
			return fmt.Errorf("message too large (%d bytes)", n)
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return err
		}
		var req request
		var resp map[string]any
		if err := json.Unmarshal(buf, &req); err != nil {
			resp = map[string]any{"error": "bad request"}
		} else {
			result, err := handle(&sess, &req)
			if err != nil {
				resp = map[string]any{"id": req.ID, "error": err.Error()}
			} else {
				resp = map[string]any{"id": req.ID, "ok": result}
			}
		}
		b, _ := json.Marshal(resp)
		if err := binary.Write(out, binary.LittleEndian, uint32(len(b))); err != nil {
			return err
		}
		if _, err := out.Write(b); err != nil {
			return err
		}
	}
}

func handle(s *session.Session, r *request) (any, error) {
	switch r.Method {
	case "hello":
		_, err := os.Stat(vaultPath())
		return map[string]any{"version": version, "device": "PQ Wallet 本机签名助手", "hasVault": err == nil, "unlocked": s.Unlocked()}, nil
	case "unlock":
		v, err := os.ReadFile(vaultPath())
		if err != nil {
			return nil, errors.New("helper has no vault: run `pqwallet-host init`")
		}
		return true, s.Unlock(v, r.Password)
	case "lock":
		s.Lock()
		return true, nil
	case "accounts":
		if r.Count == 0 || r.Count > 20 {
			return nil, errors.New("count must be 1..20")
		}
		b, err := s.ExportAirgapAccounts("PQ Wallet 本机签名助手", r.ChainID, r.From, r.Count)
		if err != nil {
			return nil, err
		}
		return map[string]any{"payload": "0x" + hex.EncodeToString(b)}, nil
	case "sign":
		b, err := hex.DecodeString(strings.TrimPrefix(r.Payload, "0x"))
		if err != nil {
			return nil, err
		}
		req, err := airgap.ParseRequest(b)
		if err != nil {
			return nil, err
		}
		sig, err := s.SignAirgap(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{"payload": "0x" + hex.EncodeToString(sig)}, nil
	}
	return nil, fmt.Errorf("unknown method %q", r.Method)
}
