locals {
  prover_name                     = local.deployment_shared_names.proverFunction
  prover_capacity_provider_name   = "${local.name_prefix}-prover"
  prover_published_arn            = "${aws_lambda_function.prover.arn}:$LATEST.PUBLISHED"
  prover_function_timeout_seconds = 300
  prover_image_mapping            = jsondecode(file("${path.module}/../../../public/imageId-mapping.json"))
  prover_expected_image_id        = local.prover_image_mapping.mappings[local.prover_image_mapping.current].imageId
}

resource "aws_cloudwatch_log_group" "prover" {
  name              = "/aws/lambda/${local.name_prefix}-prover"
  retention_in_days = local.storage_retention.runtime_log_days
  tags              = local.common_tags
}

resource "aws_cloudwatch_log_group" "prover_capacity_provider" {
  name              = "/aws/lambda/capacity-provider/${local.prover_capacity_provider_name}"
  retention_in_days = local.storage_retention.runtime_log_days
  tags              = local.common_tags
}

resource "aws_iam_role" "prover_operator" {
  name                 = "${local.name_prefix}-prover-operator"
  permissions_boundary = "arn:aws:iam::aws:policy/AWSLambdaManagedEC2ResourceOperator"
  assume_role_policy   = data.aws_iam_policy_document.target_lambda_assume_role.json
  tags                 = local.common_tags
}

resource "aws_iam_role_policy_attachment" "prover_operator" {
  role       = aws_iam_role.prover_operator.name
  policy_arn = "arn:aws:iam::aws:policy/AWSLambdaManagedEC2ResourceOperator"
}

resource "aws_lambda_capacity_provider" "prover" {
  name = local.prover_capacity_provider_name
  permissions_config {
    capacity_provider_operator_role_arn = aws_iam_role.prover_operator.arn
  }
  vpc_config {
    subnet_ids         = var.prover_subnet_ids
    security_group_ids = var.prover_security_group_ids
  }
  instance_requirements = [{
    architectures           = ["x86_64"]
    allowed_instance_types  = ["g4dn.xlarge"]
    excluded_instance_types = null
  }]
  capacity_provider_scaling_config = [{
    max_vcpu_count   = 16
    scaling_mode     = "Auto"
    scaling_policies = null
  }]
  tags       = local.common_tags
  depends_on = [aws_iam_role_policy_attachment.prover_operator, aws_cloudwatch_log_group.prover_capacity_provider]
}

resource "aws_lambda_function" "prover" {
  function_name = local.prover_name
  role          = aws_iam_role.prover.arn
  package_type  = "Image"
  image_uri     = var.prover_image_uri
  architectures = ["x86_64"]
  publish       = true
  publish_to    = "LATEST_PUBLISHED"
  timeout       = local.prover_function_timeout_seconds
  memory_size   = 12288

  accelerator_config {
    accelerator_memory_size = 16
  }
  capacity_provider_config {
    lambda_managed_instances_capacity_provider_config {
      capacity_provider_arn                     = aws_lambda_capacity_provider.prover.arn
      per_execution_environment_max_concurrency = 1
      execution_environment_memory_gib_per_vcpu = 4
    }
  }
  logging_config {
    log_format       = "JSON"
    log_group        = aws_cloudwatch_log_group.prover.name
    system_log_level = "INFO"
  }
  environment {
    variables = {
      PROVER_IMAGE_DIGEST             = local.prover_image_digest
      S3_PROOF_BUCKET                 = aws_s3_bucket.proof_artifacts.bucket
      PROVER_STATE_MACHINE_ARN        = local.target_state_machine_arn
      PROVER_START_ADMISSION_FUNCTION = local.target_application_lambda_names.finalization_writer
      RUNTIME_DEPLOYMENT_ENV          = var.deployment_environment
      DEPLOYMENT_ID                   = var.deployment_id
      APP_SOURCE_SHA                  = var.app_source_sha
      DEPLOY_MODE                     = var.deploy_mode
      LOG_IP_HASH_SALT_REF            = local.runtime_reference_names.LOG_IP_HASH_SALT_REF
    }
  }
  lifecycle {
    precondition {
      condition     = local.image_signature_verifier_preflight_image_valid && can(regex("^0x[0-9a-f]{64}$", local.prover_expected_image_id))
      error_message = "The prover requires the target repository digest and a valid current mapped ImageID."
    }
  }
  tags       = local.common_tags
  depends_on = [aws_iam_role_policy.prover]
}

resource "aws_lambda_function_scaling_config" "prover" {
  function_name = aws_lambda_function.prover.function_name
  qualifier     = "$LATEST.PUBLISHED"
  function_scaling_config {
    min_execution_environments = 0
    max_execution_environments = local.application_quiesced ? 0 : 2
  }
}
