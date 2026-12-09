#!/usr/bin/env bash
# Build the loadable extension: compile the signing core to WASM and copy Go's
# wasm_exec.js next to it. Then load extension/ as an unpacked extension.
#
# Every build also regenerates release/:
#   release/pqwallet-chrome-<commit>.zip
#   release/pqwallet-firefox-<commit>.zip
#   release/SHA256SUMS
# <commit> is the short commit id, with "-dirty" when the working tree has
# uncommitted changes. Set SKIP_RELEASE=1 to build without packaging.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o extension/wasm/wallet.wasm ./cmd/walletwasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" extension/wasm/wasm_exec.js
echo "built extension/wasm/wallet.wasm ($(du -h extension/wasm/wallet.wasm | cut -f1))"

[ "${SKIP_RELEASE:-}" = 1 ] && exit 0
COMMIT=$(git rev-parse --short=12 HEAD)
[ -n "$(git status --porcelain --untracked-files=normal -- . ':!release' ':!dist')" ] && COMMIT=$COMMIT-dirty
REL=$ROOT/release
# Replace only our own outputs; anything else in release/ (for example an
# unpacked copy the user loaded into the browser) is left alone.
mkdir -p "$REL"
rm -f "$REL"/pqwallet-chrome-*.zip "$REL"/pqwallet-firefox-*.zip "$REL/SHA256SUMS"
for B in chrome firefox; do
  scripts/pack_extension.sh "$B" "$REL/pqwallet-$B-$COMMIT.zip"
done
(cd "$REL" && sha256sum pqwallet-*.zip > SHA256SUMS)
echo "release/ ($COMMIT):"
sed 's/^/  /' "$REL/SHA256SUMS"
