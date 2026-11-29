# Current Runbooks

Use this directory for incident diagnosis and operational safeguards for the
current implementation. Deployment selection and AWS change application live
in the private deployment-operation guides, not in incident runbooks.

| Runbook                   | Role                                                                                              | Use it when                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Logging](./logging.md)   | Logging controls, sensitive-data rules, and application log troubleshooting                       | Logs are missing, unsafe, or insufficient for diagnosis                            |
| [Security](./security.md) | Turnstile, no-WAF compensating controls, rate limits, edge security, and security-response checks | Abuse controls, admission, direct-origin behavior, or security posture is involved |

For a change identified during diagnosis, use the private operator documentation
to select its lane, obtain approval, and check live inventory and deployment
evidence. The diagnostic steps here grant no change authority.

Related public references:

- [Runtime observability](../../public-book/src/aws/observability.md) explains how to interpret alarms. Target-specific investigation requires operator access.
- [Terraform ownership](../infrastructure/terraform.md) explains the
  bootstrap, foundation, and app state boundaries.
- [AWS architecture diagrams](../architecture/README.md) shows the target
  runtime and proof pipeline.
- [Verification implementation](../verification/README.md) is the authority
  for verification semantics and the public/private artifact contract.

The AWS commands in these runbooks remain scoped to `stark-dev/develop`.
Production `stark-prod/main` requires its own target-bound operator procedure
and separate authorization. Historical migration or legacy material is not an
operational authority for the current runtime.
