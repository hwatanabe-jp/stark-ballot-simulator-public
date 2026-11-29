#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
if (( $# > 1 )); then
  echo "usage: $0 [canonical-development-host]" >&2
  exit 2
fi
host="${1:-$root/.tmp/prover-cli/host}"
[[ "$host" = /* ]] || host="$PWD/$host"
if [[ ! -x "$host" || ! -f "$host" ]]; then
  echo "Canonical development host executable required: $host" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mapping="$root/public/imageId-mapping.json"
journals="$root/zkvm/methods/guest/testdata/fixture-journals.json"
for kind in valid tampered; do
  input="$work/$kind.json"
  cp "$root/zkvm/test-data/test-fixture-$kind.json" "$input"
  RISC0_DEV_MODE=1 "$host" "$input"
  jq -es --arg kind "$kind" --slurpfile journals "$journals" --slurpfile mapping "$mapping" '
    def camel_case: split("_") | .[0] + (.[1:] | map((.[:1] | ascii_upcase) + .[1:]) | join(""));
    ($journals[0][$kind] | with_entries(.key |= camel_case)) as $expected |
    $mapping[0] as $map |
    ($map.mappings[$map.current].imageId) as $image |
    ($image | type == "string" and test("^0x[0-9a-f]{64}$")) and
    $expected.methodVersion == ($map.current | tonumber) and
    (if length == 1 and .[0].imageId != $image then
      error("Host journal ImageID mismatch with public/imageId-mapping.json")
    else . == [($expected + {imageId: $image})] end)
  ' "$work/$kind-output.json" >/dev/null
  echo "$kind fixture passed"
done
