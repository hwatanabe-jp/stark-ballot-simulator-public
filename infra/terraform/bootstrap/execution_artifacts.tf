locals {
  app_artifact_kms_alias                      = local.app_lane_authority.names.artifactKmsAlias
  app_pipeline_execution_artifact_bucket_name = local.app_lane_authority.names.artifactBucket
}
resource "aws_kms_key" "app_pipeline_artifacts" {
  count = 1

  description             = "STARK Ballot Simulator app pipeline artifact key for ${var.account_alias}/${var.deployment_environment}/app"
  deletion_window_in_days = 30
  key_usage               = "ENCRYPT_DECRYPT"
  policy                  = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { AWS = "arn:aws:iam::${var.aws_account_id}:root" }, Action = "kms:*", Resource = "*" }] })
  tags = merge(local.common_tags, {
    StateScope = "app"
  })

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "app_pipeline_artifacts" {
  count = 1

  name          = local.app_artifact_kms_alias
  target_key_id = aws_kms_key.app_pipeline_artifacts[0].key_id
}

resource "aws_s3_bucket" "app_pipeline_execution_artifacts" {
  count = 1

  bucket = local.app_pipeline_execution_artifact_bucket_name
  tags = merge(local.common_tags, {
    StateScope = "app"
  })

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "app_pipeline_execution_artifacts" {
  count = 1

  bucket                  = aws_s3_bucket.app_pipeline_execution_artifacts[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "app_pipeline_execution_artifacts" {
  count = 1

  bucket = aws_s3_bucket.app_pipeline_execution_artifacts[0].id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "app_pipeline_execution_artifacts" {
  count = 1

  bucket = aws_s3_bucket.app_pipeline_execution_artifacts[0].id

  rule {
    id     = "expire-full-app-execution-artifacts"
    status = "Enabled"

    filter {}

    expiration {
      days = local.storage_retention.app_pipeline_artifact_days
    }

    noncurrent_version_expiration {
      noncurrent_days = local.storage_retention.app_pipeline_artifact_days
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = local.storage_retention.incomplete_multipart_retention_days
    }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "app_pipeline_execution_artifacts" {
  count = 1

  bucket = aws_s3_bucket.app_pipeline_execution_artifacts[0].id

  rule {
    apply_server_side_encryption_by_default {
      kms_master_key_id = aws_kms_alias.app_pipeline_artifacts[0].name
      sse_algorithm     = "aws:kms"
    }

    bucket_key_enabled = true
  }
}

data "aws_iam_policy_document" "app_pipeline_execution_artifacts_bucket" {
  count = 1

  # The saved plan can contain the CloudFront origin header.
  statement {
    sid    = "ProtectSavedPlanReads"
    effect = "Deny"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions   = ["s3:GetObject*"]
    resources = ["${aws_s3_bucket.app_pipeline_execution_artifacts[0].arn}/*/Plan/*"]
    condition {
      test     = "ArnNotEquals"
      variable = "aws:PrincipalArn"
      values   = concat(var.backend_principal_arns, [local.role_arns.apply, local.role_arns.pipeline])
    }
  }
  statement {
    sid    = "ProtectSavedPlanWrites"
    effect = "Deny"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.app_pipeline_execution_artifacts[0].arn}/*/Plan/*"]
    condition {
      test     = "ArnNotEquals"
      variable = "aws:PrincipalArn"
      values   = [local.role_arns.plan]
    }
  }

  statement {
    sid    = "DenyInsecureTransport"
    effect = "Deny"

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.app_pipeline_execution_artifacts[0].arn,
      "${aws_s3_bucket.app_pipeline_execution_artifacts[0].arn}/*",
    ]

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "app_pipeline_execution_artifacts" {
  count = 1

  bucket = aws_s3_bucket.app_pipeline_execution_artifacts[0].id
  policy = data.aws_iam_policy_document.app_pipeline_execution_artifacts_bucket[0].json
}
