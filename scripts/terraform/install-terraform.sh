#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

if (( $# != 0 )); then
  echo "Usage: $0" >&2
  exit 2
fi

readonly terraform_version=1.17.2
readonly terraform_sha256=e6f16b2f0b137ee5729caa8c4e79a3bae4ee261acd198a1fcfa8584a6296605b
readonly terraform_archive=/tmp/stark-ballot-terraform.zip
readonly terraform_identity=/tmp/stark-ballot-terraform-version.json

curl -fsSLo "$terraform_archive" \
  "https://releases.hashicorp.com/terraform/$terraform_version/terraform_${terraform_version}_linux_amd64.zip"
printf '%s  %s\n' "$terraform_sha256" "$terraform_archive" | sha256sum --check --status
unzip -q -o "$terraform_archive" -d /usr/local/bin
terraform version -json >"$terraform_identity"
jq -e -c \
  --arg terraform_version "$terraform_version" \
  'select(.terraform_version == $terraform_version and .platform == "linux_amd64") | {terraform_version, platform}' \
  "$terraform_identity"
