data "aws_ssm_parameter" "api_origin_verify_header" {
  name            = local.api_origin_verify_header_secret_ref
  with_decryption = true

  lifecycle {
    postcondition {
      condition     = self.type == "SecureString" && self.name == local.api_origin_verify_header_secret_ref && self.arn == local.runtime_parameter_arns.EXPECTED_ORIGIN_VERIFY_HEADER_REF
      error_message = "The origin header requires the target SecureString parameter."
    }
  }
}
