data "aws_secretsmanager_secret" "prover_log_hash_salt" {
  name = local.runtime_reference_names.LOG_IP_HASH_SALT_REF
}

resource "aws_iam_role" "prover" {
  name                 = "${local.name_prefix}-prover-function"
  permissions_boundary = "arn:aws:iam::${var.aws_account_id}:policy/sbs-${var.account_alias}-${var.deployment_environment}-runtime"
  assume_role_policy   = data.aws_iam_policy_document.target_lambda_assume_role.json
  tags                 = local.common_tags
}

data "aws_iam_policy_document" "prover" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.prover.arn}:log-stream:*"]
  }

  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [data.aws_secretsmanager_secret.prover_log_hash_salt.arn]
  }

  statement {
    sid       = "AdmitProverStart"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:${var.aws_region}:${var.aws_account_id}:function:${local.target_application_lambda_names.finalization_writer}"]
  }

  statement {
    sid    = "UseProofArtifactBucket"
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:PutObject",
    ]
    resources = ["${aws_s3_bucket.proof_artifacts.arn}/${local.proof_artifact_prefix}*"]
  }

  statement {
    sid    = "ListProofArtifactPrefix"
    effect = "Allow"

    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.proof_artifacts.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = [local.proof_artifact_prefix, "${local.proof_artifact_prefix}*"]
    }
  }
}

resource "aws_iam_role_policy" "prover" {
  name   = "${local.name_prefix}-prover-function"
  role   = aws_iam_role.prover.id
  policy = data.aws_iam_policy_document.prover.json
}

