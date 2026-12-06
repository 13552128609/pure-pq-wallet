#!/usr/bin/env bash
# Build the loadable extension: compile the signing core to WASM and copy Go's
# wasm_exec.js next to it. Then load extension/ as an unpacked extension.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o extension/wasm/wallet.wasm ./cmd/walletwasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" extension/wasm/wasm_exec.js
echo "built extension/wasm/wallet.wasm ($(du -h extension/wasm/wallet.wasm | cut -f1))"
