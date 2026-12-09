#!/usr/bin/env bash
# Render extension/icons/*.png from the SVG sources. Draws each SVG at 512 px
# with headless Chrome (a large window: small windows clip the screenshot),
# then downsamples with Pillow: icon.svg -> 128, 48; icon-small.svg -> 32, 16.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ICONS=$ROOT/extension/icons
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
for f in icon icon-small; do
  printf '<html><body style="margin:0;background:transparent"><img src="file://%s/%s.svg" width="512" height="512" style="display:block"></body></html>' "$ICONS" "$f" > "$TMP/$f.html"
  google-chrome --headless=new --disable-gpu --user-data-dir="$TMP/profile" --hide-scrollbars \
    --default-background-color=00000000 --window-size=700,700 --screenshot="$TMP/$f.png" "file://$TMP/$f.html" >/dev/null 2>&1
done
python3 -I - "$TMP" "$ICONS" <<'PY'
import sys
from PIL import Image
tmp, out = sys.argv[1:]
for src, sizes in [("icon", [128, 48]), ("icon-small", [32, 16])]:
    im = Image.open(f"{tmp}/{src}.png").convert("RGBA").crop((0, 0, 512, 512))
    for n in sizes:
        im.resize((n, n), Image.LANCZOS).save(f"{out}/icon{n}.png", optimize=True)
        print(f"wrote extension/icons/icon{n}.png")
PY
