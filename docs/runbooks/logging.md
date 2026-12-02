# Logging Runbook

Use a bounded UTC incident window for the selected develop or main target. Start with the
producer, the accepted deployment and the event's identity. The [observability specification](../../public-book/src/aws/observability.md)
defines the signals and their limits.

## Identify the record shape

| Producer             | Where to look                                                                                                                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node Lambda handlers | The JSON envelope holds `timestamp`, `level` and `requestId`. Read app fields under `message.*`. Most use the shared logger. The image-signature verifier logs bounded `verification_started` and `verification_completed` objects with fixed fields. |
| GPU prover           | Read the flat NDJSON `prover_summary` record.                                                                                                                                                                                                         |
| Operations ledger    | Read the flat, allowlisted event for the named pipeline, accepted deployment or alarm transition.                                                                                                                                                     |
| REST API Gateway     | Read the flat access log. Join its `requestId` to the application's `request_id`. Both use the trusted `requestContext.extendedRequestId`.                                                                                                            |

A Lambda metric filter selects `$.message.*`. Searching those fields on a flat record
can produce an empty result for a healthy producer. Missing trusted Gateway identity
fails invocation admission before raw request logging. REST execution logging and data
tracing are disabled. Client-supplied request IDs cannot establish the join.

## Correlate without exposing evidence

The [runtime profile](../../packages/runtime-config/src/env/runtimeProfile.ts) admits the target-specific salt reference.
The [observability validator](../../packages/runtime-config/src/env/observability.ts) requires JSON logging,
a valid deployment identity and a resolved salt other than the local default. Split the window at a salt
rotation because the domain-separated `ip_*`, `sid_*` and `key_*` hashes change.

- Never log capability tokens, secret values, raw cookies, vote openings,
  private zkVM inputs, private artifact contents, presigned URLs, raw IP
  addresses, raw session IDs, full S3 keys or URIs, or local bundle paths.
- Production call sites must hash storage keys and paths before logging them.
  Correlate runtime events by bounded `finalization_id`. Use the bounded
  `pipeline_execution_id` in accepted-deployment events, normalized ledger
  records and pipeline-failure SNS notifications. Keep both out of metric dimensions.
  Prefer the domain-separated `ip_*`, `sid_*` and `key_*` hashes for IPs,
  session IDs and storage locations.
- Keep debug-level records narrow, bounded, and temporary. Logging failure must
  not change application, verification, or cryptographic decisions.

Keep each attempt separate. For a red verification, correlate the terminal worker result,
server scenario and the same finalization's browser observation. A capability-protected
observation carries only the four local Cast statuses. The server derives the summary,
failure category and scenario. A browser that submits no observation produces no
`verification_run_summary` through this path. See the [verification contract](../verification/README.md).

## Missing or inconsistent events

1. Confirm target, log group, retention window, producer shape and deployed source.
   Compare REST access logs with the Lambda invocation. An edge or pre-handler rejection
   can leave no application event. Inspect the [admission boundary](./security.md#admission-evidence).
2. For Node Lambda records, inspect `message`. Check the bootstrap and salt reference for shared-logger handlers.
   The image-signature verifier uses `console.log`. For the GPU and ledger, use their flat fields.
3. For a missing `finalization_admitted`, check the first durable transition from absent
   state to pending. Look for `event` and `finalization_id` alongside the common logger fields. Idempotent
   retries emit no second admission. Deduplicate deliveries by that bounded identifier.
   Allow the completion deadline and event-delivery grace before classifying a stall.
   Zero eligible attempts is insufficient evidence.
4. For a stuck attempt, check the one-minute sweep's `FailedInvocations` metric, then
   writer errors, index reads and persistence. A sweep summary counts visited rows and
   failures. Only the persisted outcome establishes a completed transition.
5. For a missing verification event or metric, confirm the terminal browser submission,
   the admitted fingerprint, exact event shape and filter in the same window. A successful
   query alone establishes neither event delivery nor filter matching. For notifications,
   distinguish configured subscription, confirmation and observed delivery.

Record redacted observations and any gap that the available window cannot answer.
The public Hono path admits no request-scoped debug switch. Keep raw requests, debug
headers and synthetic traffic out of incident diagnosis.
