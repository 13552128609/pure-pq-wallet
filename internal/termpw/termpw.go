// Package termpw reads passwords from a terminal without echoing them.
package termpw

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

// ErrMismatch is returned by New when the two entries differ.
var ErrMismatch = errors.New("the two passwords do not match")

// Ask prints prompt to stderr and reads one password from f. On a Linux
// terminal the input is not echoed; otherwise one plain line is read.
func Ask(f *os.File, prompt string) (string, error) {
	fmt.Fprint(os.Stderr, prompt)
	pw, tty, err := readSecret(f)
	if err != nil {
		return "", err
	}
	if !tty {
		return ReadLine(f)
	}
	return pw, nil
}

// New asks for a new password; on a terminal it asks twice and checks that
// both entries match. Off a terminal it reads one line.
func New(f *os.File, prompt string) (string, error) {
	fmt.Fprint(os.Stderr, prompt)
	pw, tty, err := readSecret(f)
	if err != nil {
		return "", err
	}
	if !tty {
		return ReadLine(f)
	}
	fmt.Fprint(os.Stderr, "repeat the password: ")
	again, _, err := readSecret(f)
	if err != nil {
		return "", err
	}
	if again != pw {
		return "", ErrMismatch
	}
	return pw, nil
}

// ReadLine reads one line from f byte by byte (no buffering past the newline,
// so the rest of f stays readable) and trims surrounding space.
func ReadLine(f *os.File) (string, error) {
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

// IsTerminal reports whether f is a terminal (Linux only; false elsewhere).
func IsTerminal(f *os.File) bool { return isTerminal(f) }
