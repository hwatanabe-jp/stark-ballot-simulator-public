#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

if (( $# != 1 )); then
  echo "Usage: scripts/tests/prover-container-smoke.sh <image-uri>" >&2
  exit 2
fi

image_uri="$1"
if [[ ! "$image_uri" =~ ^[A-Za-z0-9._:/@-]+$ ]]; then
  echo "The prover image URI is empty or malformed." >&2
  exit 2
fi

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture_dir="${root_dir}/zkvm/test-data"
failure_marker_contract_path="${root_dir}/infra/docker/prover-failure-marker-contract.json"
container_posture=(
  --pull=never
  --read-only
  --cap-drop ALL
  --user 993:990
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777
  --network none
)

failed=0
fail() {
  printf 'FAIL %s\n' "$*" >&2
  failed=1
}

# Keep all named checks and bound the amount of tool output per probe.
excerpt() {
  awk -v limit="$1" 'NR <= limit { print substr($0, 1, 512) } END { if (NR > limit) print "... (" NR " lines total)" }'
}

[[ -f "$fixture_dir/test-fixture-valid.json" ]] || fail "host fixture: missing $fixture_dir/test-fixture-valid.json"
[[ -f "$failure_marker_contract_path" ]] || fail "host marker contract: missing $failure_marker_contract_path"

# Keep the containers until their exit status and daemon logs have been read,
# including when the process exits before the CLI would normally attach.
containers=()
cleanup() {
  local status=$? id
  if (( status != 0 && failed == 0 )); then
    echo "FAIL smoke harness: stopped with status $status before any check reported a failure" >&2
  fi
  for id in "${containers[@]}"; do
    docker rm -fv "$id" >/dev/null || status=1
  done
  exit "$status"
}
trap cleanup EXIT

run_probe() {
  local label="$1" id started waited rc wait_status=0
  shift
  probe_output=''
  probe_status=unavailable
  id=$(docker create "${container_posture[@]}" "$@") || { rc=$?; fail "$label: docker create exit $rc: ${id:0:512}"; return; }
  containers+=("$id")
  started=$(docker start "$id" 2>&1) || { rc=$?; fail "$label: docker start exit $rc: ${started:0:512}"; return; }
  # Leave room for the entrypoint's 120-second host timeout and termination grace.
  waited=$(timeout --kill-after=5s 180s docker wait "$id" 2>&1) || wait_status=$?
  if (( wait_status == 0 )) && [[ "$waited" =~ ^[0-9]+$ ]]; then
    probe_status="$waited"
  else
    fail "$label: docker wait expected a container exit code, status $wait_status, output=${waited:0:512}"
  fi
  probe_output=$(docker logs "$id" 2>&1) || { rc=$?; fail "$label: docker logs exit $rc: ${probe_output:0:512}"; }
  if [[ -z "$probe_output" || "$probe_status" == unavailable ]] || (( probe_status > 128 )); then
    printf '%s state: ' "$label" >&2
    docker inspect --format 'status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} log-driver={{.HostConfig.LogConfig.Type}} error={{json .State.Error}}' "$id" >&2 || fail "$label: state unavailable"
  fi
}

# Only show the non-secret image settings used by these probes.
inspect_format='{{.Architecture}} {{json .Config.Entrypoint}}
user={{json .Config.User}} workdir={{json .Config.WorkingDir}}{{range .Config.Env}}{{$k := index (split . "=") 0}}{{if or (eq $k "HOME") (eq $k "PATH") (eq $k "RISC0_HOME") (eq $k "RISC0_SERVER_PATH") (eq $k "PROVER_ARTIFACT_TOOL_BIN")}} {{.}}{{end}}{{end}}'
inspect_status=0
image_info="$(docker image inspect --format "$inspect_format" "$image_uri" 2>&1)" || inspect_status=$?
layout="${image_info%%$'\n'*}"
if (( inspect_status != 0 )) || [[ "$layout" != 'amd64 ["/opt/zkvm/bin/prover-runtime"]' ]]; then
  fail "image layout: expected amd64 [\"/opt/zkvm/bin/prover-runtime\"] (exit 0), actual exit $inspect_status"
fi
printf 'Image: %s\n' "${image_info:-<empty>}" | excerpt 3

posture_script=$(cat <<'POSTURE'
# Report each independent observation even when a previous command failed.
failed=0
check() {
  local label="$1" expected_status="$2" expected_value="$3" output status=0
  shift 3
  output=$("$@" 2>&1) || status=$?
  if [[ "$status" != "$expected_status" || (-n "$expected_value" && "$output" != "$expected_value") ]]; then
    printf 'FAIL %s: expected exit %s %s; actual exit %s, output=%q\n' \
      "$label" "$expected_status" "$expected_value" "$status" "${output:0:320}"
    failed=1
  fi
}

printf 'Identity: %s\n' "$(id 2>&1)"
printf '/tmp mount: %s\n' "$(findmnt -n -o FSTYPE,OPTIONS -T /tmp 2>&1)"
check uid 0 993 id -u
check gid 0 990 id -g
check NoNewPrivs 0 1 setpriv --no-new-privs --inh-caps=-all --ambient-caps=-all \
  /bin/sh -c 'while read -r key value; do if [ "$key" = NoNewPrivs: ]; then echo "$value"; exit 0; fi; done </proc/self/status; exit 1'
check HOME 0 /tmp printf '%s' "${HOME-<unset>}"
check RISC0_HOME 0 /opt/risc0 printf '%s' "${RISC0_HOME-<unset>}"
check RISC0_SERVER_PATH 0 /opt/risc0/bin/r0vm printf '%s' "${RISC0_SERVER_PATH-<unset>}"
check PROVER_ARTIFACT_TOOL_BIN 0 /opt/zkvm/bin/prover-artifacts printf '%s' "${PROVER_ARTIFACT_TOOL_BIN-<unset>}"
for binary in /opt/zkvm/bin/{prover-runtime,entrypoint.sh,initialize-prover.sh,host,prover-artifacts} /opt/risc0/bin/r0vm; do
  check "executable $binary" 0 '' test -x "$binary"
done
manifest=/opt/zkvm/share/public-bundle-manifest.json
printf 'Manifest permissions: %s\n' "$(stat -c '%a %U:%G %n' /opt/zkvm/share "$manifest" 2>&1)"
check "searchable /opt/zkvm/share" 0 '' test -x /opt/zkvm/share
check "readable $manifest" 0 '' test -r "$manifest"

adapter_status=0
adapter_output=$(env -u AWS_ACCOUNT_ID /opt/zkvm/bin/prover-runtime 2>&1) || adapter_status=$?
expected='{"level":"error","event":"prover_environment_unusable","step":"AWS_ACCOUNT_ID"}'
json_status=0
json_output=$(jq -es --argjson expected "$expected" '. == [$expected]' <<< "$adapter_output" 2>&1) || json_status=$?
if (( adapter_status != 1 || json_status != 0 )); then
  printf 'FAIL missing-account adapter: expected exit 1 and %s; actual exit %d, output=%q, jq exit %d (%q)\n' \
    "$expected" "$adapter_status" "${adapter_output:0:320}" "$json_status" "${json_output:0:160}"
  failed=1
fi
check "initializer with no GPU" 22 '' env CUDA_VISIBLE_DEVICES=-1 /opt/zkvm/bin/initialize-prover.sh
check "host ImageID" 0 '' /opt/zkvm/bin/host --print-image-id --json
check "AWS CLI version" 0 '' aws --version
check "writable /tmp" 0 '' touch /tmp/probe
for path in /var/task/output/probe /opt/zkvm/bin/probe /opt/risc0/probe /etc/probe; do
  check "write denied $path" 1 '' touch "$path"
done
echo "Posture checks complete."
exit "$failed"
POSTURE
)
run_probe posture --entrypoint /bin/bash "$image_uri" -c "$posture_script"
posture_status=$probe_status
posture_output=$probe_output
printf '%s\n' "${posture_output:-<empty>}" | excerpt 45
if [[ "$posture_status" != 0 || "${posture_output##*$'\n'}" != 'Posture checks complete.' ]]; then
  fail "container posture: expected exit 0 and completion record, actual exit $posture_status (see output above)"
fi

stub_probe() {
  run_probe "stub $1" \
    --mount type=bind,src="$fixture_dir",dst=/input,readonly \
    --env HOST_BIN="$1" --env INPUT_PATH=/input/test-fixture-valid.json \
    --env RUNTIME_PROFILE=local-proof-production --entrypoint /bin/bash "$image_uri" -eu -c '
      if [[ ! -r "$INPUT_PATH" ]]; then
        echo "Fixture unreadable: $INPUT_PATH" >&2
        ls -ld /input "$INPUT_PATH" >&2
        exit 1
      fi
      PROVER_WORK_DIR="$(mktemp -d /tmp/prover-work.XXXXXX)"
      export PROVER_WORK_DIR
      cd "$PROVER_WORK_DIR"
      status=0
      setpriv --no-new-privs /opt/zkvm/bin/entrypoint.sh || status=$?
      if [[ "$HOST_BIN" = /bin/false ]]; then
        cat "$PROVER_WORK_DIR/output/failure-marker.json" || \
          printf "FAIL read failure marker: expected exit 0, actual exit %d (entrypoint exit %d)\n" "$?" "$status" >&2
      fi
      exit "$status"
    '
}

check_count() {
  local label="$1" expected="$2" pattern="$3" output="$4" count
  count=$(awk -v pattern="$pattern" 'index($0, pattern) {n++} END {print n+0}' <<< "$output")
  if [[ "$count" != "$expected" ]]; then
    fail "$label: expected $expected lines containing '$pattern', actual $count"
    probe_failed=1
  fi
}

stub_probe /bin/true
success_status=$probe_status
success_output=$probe_output
probe_failed=0
if [[ "$success_status" != 0 ]]; then
  fail "successful stub host: expected exit 0, actual exit $success_status"
  probe_failed=1
fi
expected_warning='[WARN] No output artifacts detected'
if ! python3 -c '
import json
import re
import sys

warnings = 0
for raw in sys.stdin.read().splitlines():
    line = re.sub(r"^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}\] ", "", raw)
    if line == sys.argv[1]:
        warnings += 1
    elif not line.startswith("[INFO] "):
        try:
            record = json.loads(line)
        except ValueError:
            sys.exit(1)
        if not isinstance(record, dict) or record.get("level") != "info":
            sys.exit(1)
sys.exit(warnings != 1)
' "$expected_warning" <<< "$success_output"; then
  fail "successful stub diagnostics: expected informational output and exactly one '$expected_warning'"
  probe_failed=1
fi
if (( probe_failed )); then
  printf 'Successful stub output (exit %s):\n%s\n' "$success_status" "${success_output:-<empty>}" | excerpt 15 >&2
else
  awk -v expected="$expected_warning" '!index($0, expected)' <<< "$success_output" | excerpt 15
fi

stub_probe /bin/false
failure_status=$probe_status
failure_output=$probe_output
probe_failed=0
if [[ "$failure_status" != 1 ]]; then
  fail "failure-marker stub: expected exit 1, actual exit $failure_status"
  probe_failed=1
fi
check_count "failure-marker prover exit" 1 '[ERROR] zkVM execution failed with exit code 1' "$failure_output"
check_count "failure-marker errors" 1 '[ERROR]' "$failure_output"
check_count "failure-marker warnings" 0 '[WARN]' "$failure_output"
check_count "failure-marker structured errors" 1 '"level":"error"' "$failure_output"
check_count "failure-marker error summary" 1 '"result":"error","category":"prover_execution"' "$failure_output"
check_count "failure-marker structured warnings" 0 '"level":"warn"' "$failure_output"

# The failing shell is waited before the wrapper reads its private marker.
marker="${failure_output##*$'\n'}"
marker_status=0
marker_error="$(python3 - "$marker" "$failure_marker_contract_path" 2>&1 <<'PYTHON'
import json
import sys

marker_json, contract_path = sys.argv[1:3]
try:
    marker = json.loads(marker_json)
    with open(contract_path, "r", encoding="utf-8") as handle:
        contract = json.load(handle)
except (OSError, json.JSONDecodeError) as error:
    raise SystemExit(f"failure-marker contract input is not readable valid JSON: {error}") from error

if not isinstance(contract, dict) or set(contract) != {"markerFilename", "exactKeys", "categories"}:
    raise SystemExit("canonical failure-marker contract has an unexpected shape")
exact_keys = contract["exactKeys"]
categories = contract["categories"]
if (
    contract["markerFilename"] != "failure-marker.json"
    or not isinstance(exact_keys, list)
    or not exact_keys
    or any(not isinstance(key, str) or not key for key in exact_keys)
    or len(set(exact_keys)) != len(exact_keys)
    or "category" not in exact_keys
    or not isinstance(categories, list)
    or not categories
    or any(not isinstance(category, str) or not category for category in categories)
    or len(set(categories)) != len(categories)
):
    raise SystemExit("canonical failure-marker contract is invalid")
if not isinstance(marker, dict) or sorted(marker) != sorted(exact_keys):
    raise SystemExit(f"failure-marker.json must contain exactly the contract keys: {exact_keys!r}")
if marker["category"] not in categories:
    raise SystemExit("failure-marker.json category is not declared by the canonical contract")
if marker["category"] != "prover_execution":
    raise SystemExit("failure-marker.json category must be exactly 'prover_execution'")
PYTHON
)" || marker_status=$?
if (( marker_status != 0 )); then
  fail "failure-marker JSON: expected canonical marker (exit 0), actual exit $marker_status: ${marker_error:0:320}; marker=${marker:0:160}"
  probe_failed=1
fi
if (( probe_failed )); then
  printf 'Failure-marker stub output (exit %s):\n%s\n' "$failure_status" "${failure_output:-<empty>}" | excerpt 15 >&2
else
  echo "Prover failure-marker probe produced the expected diagnostics and marker."
fi
exit "$failed"
