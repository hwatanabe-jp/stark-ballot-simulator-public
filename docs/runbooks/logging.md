# Logging Runbook

Use a bounded UTC incident window for the selected develop or main target. Start with the
producer, the accepted deployment and the event's identity. The [observability specification](../../public-book/src/aws/observability.md)
defines the signals and their limits.

## Identify the record shape

| Producer             | Where to look                                                                                                                                                                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node Lambda handlers | The native JSON envelope carries `timestamp`, `level` and `requestId` outside the record. Read application fields under `message.*`. Most handlers use the shared logger. The image-signature verifier emits one bounded, closed-field object through its dedicated logger. |
| GPU prover           | Read the flat NDJSON `prover_summary` record.                                                                                                                                                                                                                               |
| Operations ledger    | Read the flat, allowlisted event for the named pipeline, accepted deployment or alarm transition.                                                                                                                                                                           |
| REST API Gateway     | Read the flat access log. Join its `requestId` to the application's `request_id`. Both use the trusted `requestContext.extendedRequestId`.                                                                                                                                  |

A Lambda metric filter selects `$.message.*`. Searching those fields on a flat record
can produce an empty result for a healthy producer. Missing trusted Gateway identity
fails invocation admission before raw request logging. REST execution logging and data
tracing are disabled. Client-supplied request IDs cannot establish the join.

## Correlate without exposing evidence

Target profiles require JSON logging, an admitted deployment identity, and a resolved
target-specific salt reference. The [runtime profile](../../packages/runtime-config/src/env/runtimeProfile.ts)
owns configuration. A local default salt is invalid on AWS. Split the window at a salt
rotation because the domain-separated `ip_*`, `sid_*` and `key_*` hashes change.

- Never log capability tokens, secret values, raw cookies, vote openings,
  private zkVM inputs, private artifact contents, presigned URLs, raw IP
  addresses, raw session IDs, full S3 keys or URIs, or local bundle paths.
- Production call sites must hash storage keys and paths before logging them.
  Use bounded `finalization_id` values for runtime lifecycle correlation and
  the allowlisted bounded `pipeline_execution_id` only in normalized ledger
  records. Keep both out of metric dimensions. Prefer the domain-separated
  `ip_*`, `sid_*`, and `key_*` hashes wherever raw identifiers or storage
  locations would otherwise be exposed.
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
2. For Lambda records, check the object under `message`, then the JSON logger bootstrap,
   salt reference and deployed configuration. For the GPU and ledger, use their flat fields.
3. For a missing `finalization_admitted`, check the first durable transition from absent
   state to pending. Its application fields are `event` and `finalization_id`. Idempotent
   retries emit no second admission. Deduplicate deliveries by that bounded identifier.
   Allow the completion deadline and event-delivery grace before classifying a stall.
   Zero eligible attempts is insufficient evidence.
4. For a stuck attempt, check the one-minute sweep's exhausted-delivery alarm, then
   writer errors, index reads and persistence. A sweep summary counts visited rows and
   failures. Only the persisted outcome establishes a completed transition.
5. For a missing verification event or metric, confirm the terminal browser submission,
   the admitted fingerprint, exact event shape and filter in the same window. A successful
   query alone establishes neither event delivery nor filter matching. For notifications,
   distinguish configured subscription, confirmation and observed delivery.

Record redacted observations and any gap that the available window cannot answer.
The public Hono path admits no request-scoped debug switch. Keep raw requests, debug
headers and synthetic traffic out of incident diagnosis.
