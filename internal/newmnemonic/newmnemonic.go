// Package newmnemonic gets the mnemonic for an `init` command: read from a
// file, or generated here and shown once on the terminal, so the plaintext
// never has to be written to disk.
package newmnemonic

import (
	"bufio"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"strings"

	"github.com/wanchain/pure-pq-wallet/bip39"
	"github.com/wanchain/pure-pq-wallet/internal/termpw"
)

// ErrNotConfirmed means the user did not reproduce the words asked for.
var ErrNotConfirmed = errors.New("the words entered do not match; nothing was saved, run init again")

// Get returns the mnemonic from file, or, when generate is set, a new one of
// words words shown on the controlling terminal and confirmed by the user.
func Get(file string, generate bool, words int) (string, error) {
	switch {
	case generate && file != "":
		return "", errors.New("use either --generate or --mnemonic-file, not both")
	case generate:
		tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
		if err != nil || !termpw.IsTerminal(tty) {
			return "", errors.New("--generate needs a terminal to show the words on")
		}
		defer tty.Close()
		m, err := bip39.Generate(words, rand.Reader)
		if err != nil {
			return "", err
		}
		return m, Confirm(tty, tty, m, rand.Reader)
	case file != "":
		b, err := os.ReadFile(file)
		if err != nil {
			return "", err
		}
		return string(b), nil
	default:
		return "", errors.New("--generate or --mnemonic-file required")
	}
}

// clearScreen clears the screen and the scrollback (xterm, VTE, most others).
const clearScreen = "\x1b[H\x1b[2J\x1b[3J"

// Confirm shows the words on w, waits until the user has written them down,
// clears the screen and asks for two of the words back from r.
func Confirm(r io.Reader, w io.Writer, mnemonic string, rnd io.Reader) error {
	words := strings.Fields(mnemonic)
	in := bufio.NewReader(r)
	fmt.Fprintf(w, "\nNew %d-word mnemonic. Write the words down on paper, in order.\n", len(words))
	fmt.Fprintf(w, "They are the only way to restore these accounts. Nothing is saved yet.\n\n")
	cols := 4
	rows := (len(words) + cols - 1) / cols
	for i := 0; i < rows; i++ {
		for c := 0; c < cols; c++ {
			if k := c*rows + i; k < len(words) {
				fmt.Fprintf(w, "  %2d. %-10s", k+1, words[k])
			}
		}
		fmt.Fprintln(w)
	}
	fmt.Fprint(w, "\nPress Enter when the words are written down (the screen is then cleared). ")
	if _, err := in.ReadString('\n'); err != nil {
		return err
	}
	fmt.Fprint(w, clearScreen)
	a, b := pick(len(words), rnd)
	for _, k := range []int{a, b} {
		fmt.Fprintf(w, "Check: word #%d? ", k+1)
		got, err := in.ReadString('\n')
		if err != nil && got == "" {
			return err
		}
		if strings.ToLower(strings.TrimSpace(got)) != words[k] {
			return ErrNotConfirmed
		}
	}
	fmt.Fprintln(w, "Words confirmed.")
	return nil
}

// pick returns two different positions below n, in increasing order.
func pick(n int, rnd io.Reader) (int, int) {
	x := randInt(n, rnd)
	y := randInt(n-1, rnd)
	if y >= x {
		y++
	}
	return min(x, y), max(x, y)
}

func randInt(n int, rnd io.Reader) int {
	v, err := rand.Int(rnd, big.NewInt(int64(n)))
	if err != nil {
		return 0
	}
	return int(v.Int64())
}
