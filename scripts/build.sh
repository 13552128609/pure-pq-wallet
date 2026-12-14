#!/usr/bin/env bash
# Build the wallet: compile the signing core to WASM and copy Go's
# wasm_exec.js next to it (extension/ can then be loaded unpacked), and
# regenerate the packages in release/:
#   release/pqwallet-chrome-<commit>.zip    unzip, then chrome://extensions -> 加载已解压的扩展程序
#   release/pqwallet-firefox-<commit>.zip   about:debugging -> 临时载入附加组件 (select manifest.json)
#   release/pqsigner-web-<commit>.zip       offline web signer (see README.txt inside)
#   release/SHA256SUMS
# <commit> is the 12-character commit id, with "-dirty" when the working tree
# has uncommitted changes. Timestamps are fixed and the WASM is built with
# -trimpath, so the same commit and Go version give the same checksums.
#
#   SKIP_RELEASE=1   compile only
#   RELEASE_DIR=dir  write the packages there instead of release/ (the tests)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o extension/wasm/wallet.wasm ./cmd/walletwasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" extension/wasm/wasm_exec.js
echo "built extension/wasm/wallet.wasm ($(du -h extension/wasm/wallet.wasm | cut -f1))"

[ "${SKIP_RELEASE:-}" = 1 ] && exit 0
COMMIT=$(git rev-parse --short=12 HEAD)
[ -n "$(git status --porcelain --untracked-files=normal -- . ':!release')" ] && COMMIT=$COMMIT-dirty
REL=$(realpath -m "${RELEASE_DIR:-$ROOT/release}")
# Replace only our own outputs; anything else in the directory (for example an
# unpacked copy the user loaded into the browser) is left alone.
mkdir -p "$REL"
rm -f "$REL"/pqwallet-chrome-*.zip "$REL"/pqwallet-firefox-*.zip "$REL"/pqsigner-web-*.zip "$REL/SHA256SUMS"

for B in chrome firefox; do
  scripts/pack_extension.sh "$B" "$REL/pqwallet-$B-$COMMIT.zip"
done

# Offline signer page: the same signing core, flat layout.
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/wasm" "$STAGE/vendor" "$STAGE/lib"
cp signer/index.html signer/signer.js signer/signer.css "$STAGE/"
cp extension/worker.js extension/popup.css extension/confirm.css "$STAGE/"
cp extension/wasm/wallet.wasm extension/wasm/wasm_exec.js "$STAGE/wasm/"
cp extension/vendor/* "$STAGE/vendor/"
cp extension/lib/qr.js extension/lib/i18n.js extension/lib/i18n_en.js extension/lib/theme.js "$STAGE/lib/"
sed -i 's#\.\./extension/#./#g' "$STAGE/index.html" "$STAGE/signer.js"
cat > "$STAGE/README.txt" <<'TXT'
PQ 离线签名器

在从不联网的设备上使用。浏览器不允许从 file:// 运行 Web Worker 和 WASM，
因此需要在本机启动一个只监听 127.0.0.1 的静态服务器，例如：

    python3 -m http.server 8765 --bind 127.0.0.1

然后用浏览器打开 http://127.0.0.1:8765/ 。服务器需要把 .wasm 以 application/wasm 发送
（python3 3.8+ 默认如此）。也可以使用命令行签名器 pqsigner（仓库 cmd/pqsigner）。
TXT
(cd "$STAGE" && TZ=UTC find . -exec touch -d '2026-01-01T00:00:00Z' {} + && zip -qrX "$REL/pqsigner-web-$COMMIT.zip" .)

(cd "$REL" && sha256sum pqwallet-chrome-*.zip pqwallet-firefox-*.zip pqsigner-web-*.zip > SHA256SUMS)
echo "${REL#$ROOT/}/ ($COMMIT):"
sed 's/^/  /' "$REL/SHA256SUMS"
