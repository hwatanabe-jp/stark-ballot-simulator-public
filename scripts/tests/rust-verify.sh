#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

production_test() {
  local name=tests::production_feature_rejects_risc0_dev_mode_env
  local result
  result=$(cargo test --locked "$@" --features production "$name" -- --exact --format terse) || {
    printf '%s\n' "$result" >&2
    return 1
  }
  printf '%s\n' "$result"
  grep -q '^test result: ok\. 1 passed; 0 failed;' <<<"$result"
}

verifier=(--manifest-path verifier-service/Cargo.toml)
zkvm=(--manifest-path zkvm/Cargo.toml)
case "${1:-full}" in
  production-verifier) production_test "${verifier[@]}" --lib; exit ;;
  production-host) RISC0_SKIP_BUILD=1 production_test "${zkvm[@]}" -p host --bin host; exit ;;
  native) ;;
  full)
    missing=()
    rustc +risc0 -vV 2>/dev/null | grep -Fxq 'commit-hash: e638c6cfea1eff5fbbb24a27e60538e3760d21b8' || missing+=('RISC Zero guest Rust 1.97.0')
    "${RISC0_SERVER_PATH:-r0vm}" --version 2>/dev/null | grep -Eq '(^| )3\.1\.0($| )' || missing+=('r0vm 3.1.0')
    cargo risczero --version 2>/dev/null | grep -Eq '(^| )3\.1\.0($| )' || missing+=('cargo-risczero 3.1.0')
    if [[ -v RISC0_SKIP_BUILD ]]; then missing+=('RISC0_SKIP_BUILD must be unset'); fi
    if (( ${#missing[@]} )); then
      printf 'Full Rust verification requires: %s\n' "${missing[@]}" >&2
      echo 'See docs/guides/risc0-setup.md. For native checks run pnpm rust:verify native.' >&2
      exit 1
    fi ;;
  *) echo 'usage: rust-verify.sh [full|native|production-verifier|production-host]' >&2; exit 2 ;;
esac

cargo fmt --all "${verifier[@]}" --check
cargo fmt --all "${zkvm[@]}" --check
cargo clippy --locked "${verifier[@]}" --all-targets -- -D warnings
cargo test --locked "${verifier[@]}"
production_test "${verifier[@]}" --lib
RISC0_SKIP_BUILD=1 cargo clippy --locked "${zkvm[@]}" --all-targets -- -D warnings
RISC0_SKIP_BUILD=1 production_test "${zkvm[@]}" -p host --bin host
if [[ ${1:-full} == native ]]; then
  cargo test --locked "${zkvm[@]}" -p contract-core -p prover-runtime
  cargo test --locked "${zkvm[@]}" -p guest --lib
  RISC0_SKIP_BUILD=1 cargo test --locked "${zkvm[@]}" -p host -- \
    --skip tests::test_exact_included_bitmap_matches_guest_output_for_same_input \
    --skip tests::test_guest_accepts_extra_records_beyond_tree_size_and_counts_them_as_rejected
  echo 'Native checks passed. Full verification also executes the embedded guest.'
else
  cargo test --locked --workspace "${zkvm[@]}"
fi
