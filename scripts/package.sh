#!/usr/bin/env bash
# Build unsigned packages for internal testing (developer-mode install):
#   dist/pqwallet-chrome-<version>.zip    unzip, then chrome://extensions -> 加载已解压的扩展程序
#   dist/pqwallet-firefox-<version>.zip   about:debugging -> 临时载入附加组件 (select manifest.json)
#   dist/pqsigner-web-<version>.zip
#   dist/SHA256SUMS
# scripts/build.sh (run first) also regenerates the per-commit packages in release/
# Each package gets a manifest without the other browser's keys.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
scripts/build.sh
VERSION=$(node -p 'require("./extension/manifest.json").version')
OUT=$ROOT/dist
rm -rf "$OUT"; mkdir -p "$OUT"
for B in chrome firefox; do
  scripts/pack_extension.sh "$B" "$OUT/pqwallet-$B-$VERSION.zip"
done
# Offline signer page: the same signing core, flat layout.
STAGE=$(mktemp -d)
mkdir -p "$STAGE/wasm" "$STAGE/vendor" "$STAGE/lib"
cp signer/index.html signer/signer.js signer/signer.css "$STAGE/"
cp extension/worker.js extension/popup.css extension/confirm.css "$STAGE/"
cp extension/wasm/wallet.wasm extension/wasm/wasm_exec.js "$STAGE/wasm/"
cp extension/vendor/* "$STAGE/vendor/"
cp extension/lib/qr.js "$STAGE/lib/"
sed -i 's#\.\./extension/#./#g' "$STAGE/index.html" "$STAGE/signer.js"
cat > "$STAGE/README.txt" <<'TXT'
PQ 离线签名器

在从不联网的设备上使用。浏览器不允许从 file:// 运行 Web Worker 和 WASM，
因此需要在本机启动一个只监听 127.0.0.1 的静态服务器，例如：

    python3 -m http.server 8765 --bind 127.0.0.1

然后用浏览器打开 http://127.0.0.1:8765/ 。服务器需要把 .wasm 以 application/wasm 发送
（python3 3.8+ 默认如此）。也可以使用命令行签名器 pqsigner（仓库 cmd/pqsigner）。
TXT
(cd "$STAGE" && TZ=UTC find . -exec touch -d '2026-01-01T00:00:00Z' {} + && zip -qrX "$OUT/pqsigner-web-$VERSION.zip" .)
rm -rf "$STAGE"

(cd "$OUT" && sha256sum *.zip > SHA256SUMS)
cat "$OUT/SHA256SUMS"
ls -la "$OUT"
