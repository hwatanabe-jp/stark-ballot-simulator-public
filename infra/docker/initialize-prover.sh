#!/bin/bash
# The adapter captures stdout in memory. Only the JSON-encoded salt may use it.
set -euo pipefail
umask 077
# The adapter maps exit codes to fixed step names. No tool output is logged.
for binary in /opt/zkvm/bin/{entrypoint.sh,host,prover-artifacts} /opt/risc0/bin/r0vm; do
    test -x "$binary" || exit 20
done
test -r /opt/zkvm/share/public-bundle-manifest.json || exit 20
python3 - <<'PY' || exit 22
import ctypes

driver = ctypes.CDLL("libcuda.so.1")
count = ctypes.c_int()
if driver.cuInit(0) or driver.cuDeviceGetCount(ctypes.byref(count)) or count.value != 1:
    raise SystemExit(1)
PY
version="$(/opt/risc0/bin/r0vm --version)" || exit 21
[[ "$version" == 'risc0-r0vm 3.1.0' ]] || exit 21
if aws secretsmanager get-secret-value --secret-id "$LOG_IP_HASH_SALT_REF" \
  --query '[ARN,Name,SecretString]' --output json --no-cli-pager --cli-connect-timeout 2 --cli-read-timeout 5 |
  jq -ce --arg name "$LOG_IP_HASH_SALT_REF" \
    --arg prefix "arn:aws:secretsmanager:$AWS_REGION:$AWS_ACCOUNT_ID:secret:$LOG_IP_HASH_SALT_REF-" \
    'select(.[1] == $name and (.[0] | startswith($prefix) and (ltrimstr($prefix) | test("^[A-Za-z0-9]{6}$"))))
     | .[2] | strings'; then
    exit 0
else
    # Capture both statuses before another command overwrites PIPESTATUS.
    status=("${PIPESTATUS[@]}")
    (( status[0] == 0 )) || exit 23
    exit 24
fi
