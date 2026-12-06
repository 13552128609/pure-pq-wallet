#!/usr/bin/env bash
# End-to-end: build the chain node and the wallet WASM, start a one-validator
# devnet, fund the PQHD test account, then
#   1. drive the extension in real Chrome (test/e2e_chrome.mjs)
#   2. run the ethers v6 BrowserProvider compatibility test (test/ethers_compat.mjs)
#
#   test/e2e.sh            # needs ../pure-pq-chain, Go 1.25, Node 20+, google-chrome
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
CHAIN=${PQ_CHAIN:-$ROOT/../pure-pq-chain}
WORK=${PQ_WORK:-$ROOT/test/.work}
PORT=${PQ_HTTP_PORT:-18660}
RPC=http://127.0.0.1:$PORT
D=$WORK/devnet
mkdir -p "$WORK"

say() { echo "[$(date +%H:%M:%S)] $*"; }

if [ "${REBUILD_CHAIN:-0}" = 1 ] || [ ! -x "$WORK/bin/pqnode" ] || [ ! -x "$WORK/bin/pqwallet" ]; then
  say "build pqnode/pqwallet from $CHAIN (into $WORK/bin, the chain checkout is not modified)"
  (cd "$ROOT" && go build -o "$WORK/bin/" github.com/wanchain/pure-pq-chain/cmd/pqnode github.com/wanchain/pure-pq-chain/cmd/pqwallet)
else
  say "reuse $WORK/bin/pqnode, pqwallet (REBUILD_CHAIN=1 to rebuild)"
fi
say "build extension/wasm/wallet.wasm"
(cd "$ROOT" && GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o extension/wasm/wallet.wasm ./cmd/walletwasm)
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$ROOT/extension/wasm/wasm_exec.js"
say "wallet.wasm $(du -h "$ROOT/extension/wasm/wallet.wasm" | cut -f1)"

rm -rf "$D"
"$WORK/bin/pqwallet" devnet --out "$D" --validators 1 --accounts 1 --period 2 >/dev/null
"$WORK/bin/pqnode" --datadir "$D/v0" --genesis "$D/genesis.json" --validator-key "$(ls "$D"/validator0/UTC*)" \
  --password-file "$D/password.txt" --nodekey "$D/validator0/nodekey" --p2p none --http "127.0.0.1:$PORT" \
  > "$D/node.log" 2>&1 &
NODE=$!
trap 'kill -INT $NODE 2>/dev/null; sleep 1; kill -9 $NODE 2>/dev/null || true' EXIT
for _ in $(seq 30); do
  curl -sf -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' "$RPC" >/dev/null && break
  sleep 1
done
say "devnet up at $RPC"

# PQHD test accounts of "abandon ... about" (pqhd/testdata/pqhd-v1.json): fund #0 and #2 so that
# restoring the wallet must discover #0..#2 across the unused #1.
KS=$(ls "$D"/keystore/UTC*)
for name in abandon-128s-acct0 abandon-128s-acct2; do
  ACCT=$(python3 -c "import json;print([v for v in json.load(open('$ROOT/pqhd/testdata/pqhd-v1.json')) if v['name']=='$name'][0]['address'])")
  say "fund $name $ACCT"
  PQ_PASSWORD=$(cat "$D/password.txt") "$WORK/bin/pqwallet" transfer --rpc "$RPC" --key "$KS" --to "$ACCT" --value 1000 --wait
done
export PQ_KEYSTORE=$KS PQ_KEYSTORE_PASSWORD_FILE=$D/password.txt PQ_CLI=$WORK/bin/pqwallet

# Contracts for the DApp test (artifacts from the chain repo): an ERC-20 with
# tokens for account #0, and PQVerifyDemo (calls the 0x…0901 precompile).
export PQ_PASSWORD=$(cat "$D/password.txt")
ACCT0=$(python3 -c "import json;print([v for v in json.load(open('$ROOT/pqhd/testdata/pqhd-v1.json')) if v['name']=='abandon-128s-acct0'][0]['address'])")
PQ_TOKEN=$("$WORK/bin/pqwallet" token deploy --rpc "$RPC" --key "$KS" --name "Test PQ Token" --symbol TPQ --supply 1000000 | sed -n 's/^token: \(0x[0-9a-fA-F]*\).*/\1/p')
"$WORK/bin/pqwallet" token transfer --rpc "$RPC" --key "$KS" --token "$PQ_TOKEN" --to "$ACCT0" --amount 1000 >/dev/null
PQ_VERIFIER=$("$WORK/bin/pqwallet" deploy --rpc "$RPC" --key "$KS" --artifact "$CHAIN/contracts/build/PQVerifyDemo.json" | sed -n 's/^contract: \(0x[0-9a-fA-F]*\).*/\1/p')
unset PQ_PASSWORD
export PQ_TOKEN PQ_VERIFIER
say "token $PQ_TOKEN, PQVerifyDemo $PQ_VERIFIER"

rc=0
say "== Chrome extension end-to-end =="
PQ_RPC=$RPC node "$ROOT/test/e2e_chrome.mjs" || rc=1
say "== DApp end-to-end (provider, confirmation window, pre-signing) =="
PQ_RPC=$RPC node "$ROOT/test/e2e_dapp.mjs" || rc=1
say "== ethers v6 BrowserProvider compatibility =="
PQ_RPC=$RPC node "$ROOT/test/ethers_compat.mjs" || rc=1
if [ "${SHOTS:-0}" = 1 ]; then
  say "== screenshots -> $WORK/shots =="
  PQ_RPC=$RPC SHOTS_DIR=$WORK/shots node "$ROOT/test/screenshots.mjs" || rc=1
fi
[ $rc -eq 0 ] && say "RESULT: e2e PASSED" || say "RESULT: e2e FAILED"
exit $rc
