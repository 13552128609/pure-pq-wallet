// Command pqhd-vectors regenerates pqhd/testdata/pqhd-v1.json.
//
//	go run ./cmd/pqhd-vectors > pqhd/testdata/pqhd-v1.json
//
// Published vectors must never change; pqhd tests fail if they do.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/wanchain/pure-pq-wallet/pqhd"
)

func main() {
	out := make([]pqhd.Vector, 0, len(pqhd.Vectors))
	for _, in := range pqhd.Vectors {
		v, err := pqhd.MakeVector(in)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", in.Name, err)
			os.Exit(1)
		}
		out = append(out, v)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	if err := enc.Encode(out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
