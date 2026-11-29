#!/usr/bin/env bash
set -euo pipefail

version='0.36.0'
sha512='SiiJsBhZqdBiPHTEl6OT3sASrRrKIcYTQMsVGXx6EE/gM8WFMwYjeIX8Tt8RiU4Iv2J6LbT8KpGfCOsBpRWB/w=='
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
cd "$work_dir"

npm pack --silent --ignore-scripts "corepack@$version"
archive="corepack-$version.tgz"
digest="$(node -p 'require("node:crypto").hash("sha512", require("node:fs").readFileSync(process.argv[1]), "base64")' "$archive")"
if [[ "$digest" != "$sha512" ]]; then
  echo "Corepack $version tarball failed SHA-512 verification." >&2
  exit 1
fi
npm install --global --offline --ignore-scripts "./$archive"
