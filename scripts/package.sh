#!/usr/bin/env bash
# Build unsigned packages for internal testing (developer-mode install):
#   dist/pqwallet-chrome-<version>.zip    unzip, then chrome://extensions -> 加载已解压的扩展程序
#   dist/pqwallet-firefox-<version>.zip   about:debugging -> 临时载入附加组件 (select manifest.json)
#   dist/SHA256SUMS
# Each package gets a manifest without the other browser's keys.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
scripts/build.sh
VERSION=$(node -p 'require("./extension/manifest.json").version')
OUT=$ROOT/dist
rm -rf "$OUT"; mkdir -p "$OUT"
FILES=$(cd extension && find . -type f ! -name manifest.json ! -name '*.map' | sort)

for B in chrome firefox; do
  STAGE=$(mktemp -d)
  (cd extension && cp --parents $FILES "$STAGE"/)
  node -e '
    const fs = require("fs");
    const [src, dst, b] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(src, "utf8"));
    if (b === "chrome") {
      m.background = { service_worker: "background.js", type: "module" };
      delete m.browser_specific_settings;
    } else {
      m.background = { scripts: ["background.js"], type: "module" };
      m.permissions = m.permissions.filter((p) => p !== "offscreen");
      delete m.minimum_chrome_version;
    }
    fs.writeFileSync(dst, JSON.stringify(m, null, 2) + "\n");
  ' extension/manifest.json "$STAGE/manifest.json" "$B"
  # Firefox has no offscreen API; the offscreen page is unused there.
  [ "$B" = firefox ] && rm -f "$STAGE/offscreen.html" "$STAGE/offscreen.js"
  (cd "$STAGE" && TZ=UTC find . -exec touch -d '2026-01-01T00:00:00Z' {} + && zip -qrX "$OUT/pqwallet-$B-$VERSION.zip" .)
  rm -rf "$STAGE"
done
(cd "$OUT" && sha256sum *.zip > SHA256SUMS)
cat "$OUT/SHA256SUMS"
ls -la "$OUT"
