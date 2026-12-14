//go:build !linux

package termpw

import "os"

// readSecret: echo suppression is implemented for Linux only.
func readSecret(f *os.File) (string, bool, error) { return "", false, nil }
