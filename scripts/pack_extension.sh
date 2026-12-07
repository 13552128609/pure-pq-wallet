#!/usr/bin/env bash
# Usage: scripts/pack_extension.sh <chrome|firefox> <output.zip>
# Zips extension/ (which must already be built) for one browser, with a
# manifest that has only that browser's keys. Timestamps are fixed so the same
# commit and Go version give the same bytes.
set -euo pipefail
B=$1
OUTZIP=$(realpath -m "$2")
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
case "$B" in chrome|firefox) ;; *) echo "browser must be chrome or firefox" >&2; exit 2 ;; esac
[ -f extension/wasm/wallet.wasm ] || { echo "extension/wasm/wallet.wasm missing: run scripts/build.sh" >&2; exit 1; }

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
(cd extension && find . -type f ! -name manifest.json ! -name '*.map' -print0 | sort -z | xargs -0 cp --parents -t "$STAGE")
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
rm -f "$OUTZIP"
(cd "$STAGE" && TZ=UTC find . -exec touch -d '2026-01-01T00:00:00Z' {} + && zip -qrX "$OUTZIP" .)
