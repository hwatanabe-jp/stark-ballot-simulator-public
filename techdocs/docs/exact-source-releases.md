# Exact-source reviewed releases

A release starts from an explicitly selected deployment target and source
commit. The requested commit, pipeline Source action, and build-resolved source
identity must agree. Retained evidence must match the independently selected
target. The pipeline rejects ambiguity rather than falling back to a branch head.

The exact commit can run more than once. Each execution produces a fresh image and saved Terraform plan. Privately encrypted pipeline artifacts carry the plan to Apply. Production approves the plan once. The backend lock and Terraform state protect application of that plan. The runtime verifies the selected image signature before invoking the qualified prover function. ECR retains twenty pushed images. If the serving digest has expired, rebuild, sign and deploy again.

The Public Specs define the [saved-plan and approval rules](https://specs.stark-ballot-sim.hwatanabe.dev/aws/terraform.html)
and [container image signature verification](https://specs.stark-ballot-sim.hwatanabe.dev/aws/image-signing.html).
