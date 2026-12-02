output "foundation_state_identity" {
  description = "Foundation Terraform state identity."
  value       = local.foundation_lane_authority.stateIdentity
}

output "foundation_state_backend_key" {
  description = "Expected backend key for foundation state."
  value       = local.expected_state_backend_key
}

output "runtime_reference_names" {
  description = "Target parameter names for owner-managed secrets and Foundation configuration."
  value       = local.runtime_reference_names
}

output "prover_networking" {
  description = "Foundation-owned prover networking inputs for the app handoff."
  value = {
    vpc_id                  = aws_vpc.prover.id
    prover_subnet_ids       = aws_subnet.prover[*].id
    prover_security_groups  = [aws_security_group.prover.id]
    network_authority       = "foundation-owned"
    public_subnet_exception = local.foundation_public_subnet_exception
  }
}
