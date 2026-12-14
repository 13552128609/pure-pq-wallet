//go:build linux

package termpw

import (
	"os"
	"os/signal"
	"syscall"

	"golang.org/x/sys/unix"
)

// readSecret reads one line from the terminal f without echoing it. ok is
// false when f is not a terminal (the caller then reads a plain line).
func readSecret(f *os.File) (line string, ok bool, err error) {
	fd := int(f.Fd())
	old, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return "", false, nil // not a terminal
	}
	noEcho := *old
	noEcho.Lflag &^= unix.ECHO
	noEcho.Lflag |= unix.ICANON | unix.ISIG
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, &noEcho); err != nil {
		return "", false, err
	}
	// Restore echo even if the user presses Ctrl-C at the prompt.
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	done := make(chan struct{})
	go func() {
		select {
		case <-sig:
			unix.IoctlSetTermios(fd, unix.TCSETS, old)
			os.Stderr.WriteString("\n")
			os.Exit(130)
		case <-done:
		}
	}()
	defer func() {
		close(done)
		signal.Stop(sig)
		unix.IoctlSetTermios(fd, unix.TCSETS, old)
		os.Stderr.WriteString("\n") // the user's Enter was not echoed
	}()
	line, err = ReadLine(f)
	return line, true, err
}

func isTerminal(f *os.File) bool {
	_, err := unix.IoctlGetTermios(int(f.Fd()), unix.TCGETS)
	return err == nil
}
