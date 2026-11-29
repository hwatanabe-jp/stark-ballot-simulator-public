data "aws_iam_policy_document" "app_signature_verifier_execution_boundary" {
  count = 1

  statement {
    sid    = "WriteImageSignatureVerifierLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = [
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/aws/lambda/${local.deployment_shared_names.targetLambdaFunctions.imageSignatureVerifier}:*",
    ]
  }

  statement {
    sid    = "ReadExactProverImage"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:DescribeImageSigningStatus",
      "ecr:GetDownloadUrlForLayer",
    ]
    resources = [local.prover_repo_arn]
  }

  statement {
    sid       = "GetEcrAuthorizationToken"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid     = "CheckSignerRevocation"
    effect  = "Allow"
    actions = ["signer:GetRevocationStatus"]
    resources = [
      local.signer_arn,
      "arn:aws:signer:${var.aws_region}:${var.aws_account_id}:/signing-jobs/*",
    ]
  }
}

resource "aws_iam_policy" "app_signature_verifier_execution_boundary" {
  count = 1

  name   = local.deployment_shared_names.signatureVerifierPermissionsBoundary
  policy = data.aws_iam_policy_document.app_signature_verifier_execution_boundary[0].json
  tags = merge(local.common_tags, {
    StateScope = "app"
  })
}
