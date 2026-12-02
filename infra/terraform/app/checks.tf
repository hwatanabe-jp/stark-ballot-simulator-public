check "state_identity" {
  assert {
    condition     = var.state_backend_key == local.expected_state_backend_key
    error_message = "state_backend_key must match project/account alias/deployment environment/state scope."
  }
}

resource "terraform_data" "skeletal_app_lane" {
  input = {
    account_alias          = var.account_alias
    deployment_environment = var.deployment_environment
    state_backend_key      = var.state_backend_key
    state_scope            = var.state_scope
  }

  lifecycle {
    precondition {
      condition     = !local.application_quiesced || var.deployment_environment == "develop"
      error_message = "Application maintenance admission is develop-only."
    }

    precondition {
      condition     = local.deployment_target_inputs_exact
      error_message = "App inputs must match the exact reviewed caller target and lane configuration."
    }

    precondition {
      condition     = data.aws_caller_identity.current.account_id == var.aws_account_id
      error_message = "AWS caller account must match aws_account_id."
    }

    precondition {
      condition     = data.aws_region.current.region == var.aws_region
      error_message = "AWS provider region must match aws_region."
    }

    precondition {
      condition     = local.api_origin_verify_header_configured
      error_message = "The CloudFront API origin requires a non-empty SecureString value at EXPECTED_ORIGIN_VERIFY_HEADER_REF."
    }

    precondition {
      condition = (
        !local.target_develop_operator_gate_requested
        || (local.operator_gate_keyset_configured && local.api_origin_verify_header_configured)
      )
      error_message = "operator-gated develop requires a valid tracked KMS-backed operator-gate keyset and non-empty origin-verify SecureString."
    }

    precondition {
      condition = (
        !local.target_public_session_create_enabled
        || (var.deployment_environment == "main" && local.session_create_turnstile_required)
        || (var.deployment_environment == "develop" && length(local.operator_gate_trusted_key_groups) > 0)
      )
      error_message = "Public session creation requires main with server-side Turnstile or a configured develop operator-gate key group."
    }

  }
}

check "target_public_session_turnstile_gate" {
  assert {
    condition = (
      !local.target_public_session_create_enabled
      || local.session_create_turnstile_required
      || local.target_develop_operator_gate_enabled
    )
    error_message = "Public session creation without required Turnstile is allowed only for operator-gated develop."
  }
}

check "develop_operator_gate_configured" {
  assert {
    condition = (
      !local.target_develop_operator_gate_requested
      || (local.operator_gate_keyset_configured && local.api_origin_verify_header_configured)
    )
    error_message = "operator-gated develop requires a valid tracked KMS-backed keyset and a SecureString at EXPECTED_ORIGIN_VERIFY_HEADER_REF."
  }
}

check "image_signature_verifier_timeout_budget" {
  assert {
    condition     = local.image_signature_verifier_timeout_budget_valid
    error_message = "The verifier process, signing-status retry, cleanup, handler, Step Functions, and Lambda timeout budgets must remain strictly bounded."
  }
}
