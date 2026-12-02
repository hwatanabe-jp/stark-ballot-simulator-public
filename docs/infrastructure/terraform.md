# Terraform infrastructure

Bootstrap owns the deployment control plane and backend grants. Foundation owns shared
prerequisites, including the ECR repositories and signing profile. Administrators apply
both roots locally from reviewed plans. App owns the frontend, API, data, proof runtimes and
monitoring, and applies the saved plan in the target pipeline. Each target has three separate
state keys, encrypted versioned storage and native locking. The [Terraform chapter](../../public-book/src/aws/terraform.md)
covers exact-source releases, production approval and retention. The [tooling contract](../../scripts/README.md#terraform)
identifies the pinned Terraform and AWS CLI versions and their policy checks.

## Backend rendering

The [backend renderer](../../scripts/terraform/render-backend-config.sh) reads `TERRAFORM_ACCOUNT_ALIAS`, `TERRAFORM_DEPLOYMENT_ENVIRONMENT` and `TERRAFORM_STATE_SCOPE`
from the shell, filling unset values from the repository's `.env.local` by default or the file named by `--env-file`.
The local template supplies none of these selectors. The renderer derives the region, bucket, backend key and
KMS alias from the registered target and root. Explicit bucket and KMS values must match. The administrator's
deployment helper renders from its exact-commit checkout independently of the developer's `.env.local`.

## Local drift

The administrator compares the deployed source and exact inputs with a local `terraform plan -detailed-exitcode` using the ordinary backend lock. Exit 2 reports proposed changes. A subsequent mutation requires the owning deployment procedure.

## Secret and configuration boundary

- The owner creates the five runtime secrets as standard SSM SecureStrings and maintains them through a protected channel. Foundation initializes the SSM session capability TTL to 86,400 seconds and the Turnstile site key placeholder, and ignores later changes to those values.
  The App plan reads `EXPECTED_ORIGIN_VERIFY_HEADER` from its parameter for CloudFront. Protect state access like secret access.
- The tracked develop keyset selects asymmetric KMS signers. CloudFront receives public keys, and develop
  Smoke may sign only with the paired issuer. Keep private signing material out of state, source and artifacts.
- Lambda caches resolved references on cold start. Capability rotation requires draining sessions and recycling
  consumers. Stored vote openings require the key that encrypted them. The origin header supports a single value,
  with no safe phased rotation. Coordinate Turnstile server and frontend changes. Develop cookie keys rotate
  through public-key overlap, a verified issuer switch and separate retirement.

## Security and diagnosis

- The [deployment chapters](../../public-book/src/aws/index.md) describe the runtime, observability and its trust boundaries.
- [Edge and application security](../runbooks/security.md) covers ingress, Turnstile, throttling and image admission. The [image-signing specification](../../public-book/src/aws/image-signing.md) explains digest and trust bindings.
- [Verification implementation](../verification/README.md) defines protected report delivery, public bundle membership and proof evidence.
- [Public safety scan](../../scripts/security/README.md) defines repository publication checks. The exported snapshot records its footprint in `docs/PUBLIC_REPOSITORY.md`.
