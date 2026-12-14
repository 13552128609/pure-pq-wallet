#!/usr/bin/env bash
# Generate a new BIP39 mnemonic on this machine (cmd/pqmnemonic) into a file.
#
# Prefer `pqsigner init --generate` / `pqwallet-host init --generate`: they
# show the words once and encrypt them directly, with no plaintext file.
# Use this script when you need the mnemonic as a file (e.g. for a tmpfs
# such as /dev/shm, or to feed several tools).
#
#   scripts/new_mnemonic.sh [FILE] [pqmnemonic flags...]
#
# FILE (default ./mnemonic.txt) is created with mode 0600 and never
# overwritten. Extra flags go to pqmnemonic, e.g. --words 12 or --chain 7777
# to print the first addresses. Afterwards:
#   pqsigner init --mnemonic-file FILE        (offline signer)
#   pqwallet-host init --mnemonic-file FILE   (native signing helper)
# then write the words on paper and delete FILE: shred -u FILE
#
# For an offline signer, run this on the offline machine. Needs Go if no
# pqmnemonic binary is on PATH (PQMNEMONIC=path picks one explicitly).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)

OUT=mnemonic.txt
if [[ $# -gt 0 && $1 != -* ]]; then OUT=$1; shift; fi
if [[ -e $OUT ]]; then echo "$OUT already exists; not overwriting" >&2; exit 1; fi

if command -v ip >/dev/null && ip route show default 2>/dev/null | grep -q .; then
  echo "warning: this machine has a network route. For an offline signer, generate the" >&2
  echo "         mnemonic on the offline machine instead." >&2
fi

BIN=${PQMNEMONIC:-$(command -v pqmnemonic || true)}
if [[ -z $BIN ]]; then
  command -v go >/dev/null || { echo "need Go, or a pqmnemonic binary on PATH" >&2; exit 1; }
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  (cd "$ROOT" && go build -o "$TMP/pqmnemonic" ./cmd/pqmnemonic)
  BIN=$TMP/pqmnemonic
fi

umask 077
"$BIN" --out "$OUT" "$@"
cat >&2 <<MSG

next:
  1. copy the words from $OUT onto paper (in order) and keep it safe
  2. pqsigner init --mnemonic-file $OUT        # or: pqwallet-host init --mnemonic-file $OUT
  3. shred -u $OUT
MSG
