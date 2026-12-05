#!/bin/sh
# Generates per-installation keys on first start. Keys live only in the "secrets" volume, never in git.
set -eu
for name in jwt gateway sim-admin qr hub; do
  f="/secrets/$name.key"
  if [ ! -s "$f" ]; then
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$f"
    echo "generated $f"
  fi
  chmod 444 "$f"
done
