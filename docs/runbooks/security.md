# Security Runbook

Use this guide to identify the admission layer that handled a request and preserve bounded
evidence for the target. The [runtime boundary](../../public-book/src/aws/runtime-boundary.md) describes the deployed access controls.

## Current Target Edge Posture

The targets intentionally do not deploy AWS WAF. Admission differs by target:

| Boundary             | Develop                                                                         | Main                                                                                           |
| -------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Browser entrance     | CloudFront hostname protected by signed operator cookies                        | Public hostname through authenticated Cloudflare-to-CloudFront forwarding                      |
| Public API client IP | API Gateway source IP (`TRUSTED_PROXY=api-gateway`)                             | Valid authenticated `CF-Connecting-IP` (`TRUSTED_PROXY=cloudflare`), with no proxy-IP fallback |
| Turnstile            | Disabled only behind the verified origin path and operator gate                 | Required for session creation, voting, and finalization                                        |
| Recovery containment | Explicit `target-aws-async-quiesced` profile for separately authorized recovery | No quiesced runtime profile                                                                    |

CloudFront OAC protects static S3. API Gateway throttles the REST API's `live` stage
(burst 50, rate 25). Inspect API Gateway access logs and bounded application events.
The target defines neither CloudFront request logs nor a dedicated IP-trust failure detector.

## CloudFront and API Gateway Admission

### Ordered ingress checks

On main, requests pass through Cloudflare, CloudFront, and API Gateway before
reaching Hono. Every CloudFront viewer-request behavior requires the independent
Cloudflare request-header token, the configured public hostname, and a
single client-IP header. Only the token's SHA-256 verifier is retained in
source/state. CloudFront removes the admitted token before forwarding the
request; the token is neither a browser credential nor an API-origin secret.
Missing, duplicated, or malformed admission headers fail with an edge `403`.
Direct distribution access remains rejected even when a caller forges a
Cloudflare client-IP header. Cloudflare bypasses caching for the production
hostname so CloudFront remains the static-cache owner.

The main public API accepts only a valid IPv4 or IPv6 `CF-Connecting-IP` from
this authenticated path. Missing or malformed values do not fall back to
`X-Forwarded-For`, `X-Real-IP`, or an API Gateway/shared proxy address. Terraform
orders application Lambda changes after distribution deployment so the API
cannot trust this header before all viewer behaviors enforce the token.
Develop instead uses its signed-cookie gate and API Gateway source-IP selection.

The API Gateway execute endpoint remains enabled as the CloudFront origin.
CloudFront injects a separate private origin-verification header, and target
Hono rejects a request without the expected value with
`403 SAME_ORIGIN_REQUIRED` before loading the session store or running a handler.
Keep the Cloudflare ingress token and CloudFront-to-API origin secret distinct.
Never retrieve, expose, copy, or add either secret to a direct client to make a
negative probe pass.

### Admission evidence

Use the configured same-origin target hostname for positive browser/CLI evidence:
signed operator access on develop, authenticated Cloudflare ingress and Turnstile
on main. Direct-origin smoke is negative evidence: call the execute endpoint
without the private origin header and require `SAME_ORIGIN_REQUIRED`.
Successful direct-origin application access is a security incident.

Distinguish where a rejection occurred:

| Observation                                       | Boundary to inspect                                                          |
| ------------------------------------------------- | ---------------------------------------------------------------------------- |
| Cloudflare challenge/error page                   | Cloudflare rules or service state; it is separate from application Turnstile |
| Plain CloudFront edge `403` before API forwarding | Develop cookie gate, or main hostname/token/header admission                 |
| API `SAME_ORIGIN_REQUIRED`                        | CloudFront-to-API origin verification                                        |
| API `CAPTCHA_FAILED`                              | Server-side Turnstile token/action/hostname validation                       |
| Rate-limit rejection or unavailable client IP     | Target-specific IP trust, quota, and DynamoDB dependency evidence            |

Join request IDs and response shape to REST access logs and bounded application summaries.
A viewer rejection can leave no API event.

## Turnstile Operations

The immutable server profile and its browser projection select admission. Only
`local-demo`, `static-mock-e2e`, `local-proof-development` and `local-proof-production`
permit local bypass. On main, session creation, voting and finalization require a valid
token for the expected action and allowed hostname. Develop's gated journey exercises
its own origin and operator checks.

Use the reviewed site key and hostname. The browser receives `VITE_TURNSTILE_SITE_KEY`.
The API resolves `TURNSTILE_SECRET_KEY_REF` from its secret source. Keep the raw secret
out of Terraform inputs, commands and logs. On validation failure the API returns
`CAPTCHA_FAILED`. The frontend shows `errors.captchaFailed`, clears the failed token
and lets the widget issue another.

Cloudflare configures the widget's display mode. An invisible widget still supplies a
token for server verification. Full-page Managed Challenges belong to a separate edge rule.
The [privacy page](../../apps/web/src/routes/privacy/page.tsx) discloses background
verification, possible transmission of tokens and request data (including IP addresses),
and the Turnstile Privacy Addendum.

## Rate Limiting

The current application limits are:

- `POST /api/sessions`: dedicated per-IP limiter, default 30 requests/minute
  (`SESSION_CREATE_RATE_LIMIT`, `SESSION_CREATE_RATE_LIMIT_WINDOW_MS`, and
  `SESSION_CREATE_RATE_LIMIT_MAX_BUCKETS`);
- `POST /api/sessions/:sessionId/votes`: per-IP limiter, default 10
  requests/minute (`VOTE_RATE_LIMIT`, `VOTE_RATE_LIMIT_WINDOW_MS`, and
  `VOTE_RATE_LIMIT_MAX_BUCKETS`);
- `POST /api/sessions/:sessionId/finalizations` and
  `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification`:
  per-IP zkVM limit, default 50 successful executions/24 hours, plus global
  defaults of 100/hour and 1,000/day;
- `POST /api/sessions/:sessionId/finalizations/:finalizationId/cancel`:
  dedicated per-IP limiter, default 5 requests/minute
  (`FINALIZE_CANCEL_RATE_LIMIT`, `FINALIZE_CANCEL_RATE_LIMIT_WINDOW_MS`, and
  `FINALIZE_CANCEL_RATE_LIMIT_MAX_BUCKETS`); and
- API Gateway REST `live` stage throttling, owned by
  `local.api_throttle_burst_limit` and `local.api_throttle_rate_limit` in
  `infra/terraform/app/locals.tf`.

Local profiles use in-memory rate-limit storage. Target AWS profiles use the
two DynamoDB rate-limit tables and fail closed on storage errors. Invalid vote
or zkVM attempts use the bounded attempt limit; global zkVM quotas are recorded
only after successful execution. `MAX_SESSIONS` separately rejects session
creation with `SESSION_LIMIT_EXCEEDED` when the active-session cap is reached.

Terraform fixes each target's public API proxy mode as described under
[ingress checks](#ordered-ingress-checks). Do not edit a Lambda environment
variable or use the AWS console to change a limit during an incident. A target rate-limit, API throttle, or trusted-proxy change is a
reviewed application/configuration change through the full App saved-plan lane.

## Finalization and verification admission

Check the canonical session/finalization path and matching `X-Session-Capability`.
Create, current and cancel share a strict finalization resource. Verification run takes
an empty object, and observations accept only local Cast statuses. The full-mode HMAC
callback binds bounded raw bytes and matching path/body identity and is outside the
public Gateway inventory. See the [API contract](../ui/api-contract.md) and
[artifact delivery contract](../verification/README.md#proof-bundle).

## Monitoring and alerts

Correlate `rate_limit_hit` and `turnstile_failed` with request volume and admission
responses. `rate_limit_error` points to storage or dependency failure. Expected 4xx
rejections do not enter the API 5xx numerator. There is no actionable Turnstile or
rate-limit alarm. The [observability chapter](../../public-book/src/aws/observability.md)
distinguishes sustained operational failures from the isolated verdict-invariant notification.

## Incident Response

### Admission or bot pressure

1. Verify the AWS identity, region, incident window, selected App acceptance, and
   whether the request used the configured target hostname, a direct CloudFront
   distribution address, or the API origin.
2. Classify the response using [admission evidence](#admission-evidence), then
   inspect API Gateway count/4xx/5xx and access logs, admission events, application summaries,
   DynamoDB rate-limit health, and the configured stage throttle. Account for
   requests rejected before the API.
3. Separate expected gate/origin/capability rejection, one demo client burst,
   and sparse/no-data behavior from sustained abuse or platform failure. On main,
   diagnose authenticated Cloudflare client-IP delivery without substituting
   proxy addresses.
4. Preserve request IDs and privacy-bounded evidence. Do not copy raw IPs,
   capabilities, cookies, either ingress/origin secret, or private request bodies.
5. If a code/configuration change is justified, use the full App saved-plan
   lane. Do not lower or raise a target limit with an ad hoc environment or
   console edit.

### Turnstile outage

- Do not reintroduce bypass flags or mutate the selected profile in a warm
  process. Local-only work may select one of the declared local profiles.
- The current operator-gated develop path retains the outer gate and
  origin-header boundary; its success does not establish main Turnstile health
  or authorize public fail-open behavior.
- If the separately authorized recovery procedure requires containment,
  `target-aws-async-quiesced` rejects new public sessions while preserving the
  target storage/proof contract. An incident alone does not authorize that
  transition.
- The production public path must remain Turnstile-enforced or closed. Any exception requires a named authorization with owner, scope,
  rationale, compensating controls, review/deletion gate, and validation
  evidence.
- Record the affected path and interval, selected posture, evidence, and
  authorized recovery or roll-forward.

### Security escalation

Escalate and preserve evidence for successful direct-origin application access,
capability or private-artifact exposure, unexpected origin-gate bypass,
unbounded/raw sensitive logging, image-signature-verifier bypass, or a
verification-invariant contradiction. Telemetry may initiate diagnosis only;
it must not approve a plan, alter AWS/application state, retry a cryptographic
red result, or change a verification verdict.

## CSP and Security Headers

The CloudFront response-headers policy in
`infra/terraform/app/frontend_static.tf` owns the target CSP, HSTS,
frame-options, content-type-options, referrer policy, XSS protection, and
Permissions Policy. The distribution applies that policy to both static and
API cache behaviors. The local static Hono server intentionally sets only the
minimal headers required by its test-server role and does not implement the
target CloudFront policy.

Use the Terraform contract tests to prove the repository configuration. Mock
Playwright proves application behavior behind the local static server; it does
not prove that deployed CloudFront headers are present or that the deployed CSP
admits every asset. Validate deployed headers only through an authorized
smoke using the target's configured admission path, and record the result without gate cookies,
secret headers, or account-specific identifiers.

## Target image and validation evidence

The image build checks the selected platform, source and mapped ImageID. It requires a
completed scan with zero HIGH or CRITICAL findings and signing by the configured profile.
Plan verifies the digest under its pinned trust policy. Step Functions invokes the qualified
signature verifier before each GPU invocation. Preserve failed trust or revocation evidence
and use the [prover lifecycle](../../public-book/src/aws/async-prover.md) to identify the failed stage.

Use the ingress, rate-limit and Turnstile tests beside the owning handler/widget and
the Terraform viewer-request and response-header tests. The [completion matrix](../../scripts/tests/README.md#completion-gates-by-change-area)
lists repository gates. Only authorized target smoke exercises deployed headers, admission
and the production proof path.
