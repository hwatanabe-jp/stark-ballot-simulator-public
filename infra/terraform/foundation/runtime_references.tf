resource "aws_ssm_parameter" "runtime_config" {
  for_each = {
    SESSION_CAPABILITY_TTL_SECONDS_REF = {
      name  = local.runtime_reference_names.SESSION_CAPABILITY_TTL_SECONDS_REF
      value = "86400"
    }
    VITE_TURNSTILE_SITE_KEY_REF = {
      name  = local.runtime_reference_names.VITE_TURNSTILE_SITE_KEY_REF
      value = "unset-before-deployment"
    }
  }

  name  = each.value.name
  type  = "String"
  value = each.value.value
  tags = merge(local.common_tags, {
    RuntimeReference = each.key
  })

  lifecycle {
    ignore_changes = [value]
  }
}
