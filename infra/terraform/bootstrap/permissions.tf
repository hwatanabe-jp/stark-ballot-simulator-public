locals {
  artifact              = "arn:aws:s3:::${local.app_pipeline_execution_artifact_bucket_name}"
  state_bucket          = "arn:aws:s3:::${var.state_bucket_name}"
  state_object          = "${local.state_bucket}/${local.app_state_backend_key}"
  lock_object           = "${local.state_object}.tflock"
  frontend              = "arn:aws:s3:::${local.deployment_shared_names.frontendBucket}"
  proofs                = "arn:aws:s3:::${local.deployment_shared_names.proofBucket}"
  secret_prefix         = "arn:aws:ssm:${local.region}:${local.account}:parameter${local.deployment_shared_names.runtimeSecretReferencePrefix}"
  parameter_prefix      = "arn:aws:ssm:${local.region}:${local.account}:parameter${local.deployment_shared_names.runtimeConfigReferencePrefix}"
  runtime_prefix        = local.deployment_shared_names.runtimeNamePrefix
  runtime_role_patterns = [for prefix in [local.runtime_prefix, local.deployment_shared_names.signatureRuntimeNamePrefix] : "arn:aws:iam::${local.account}:role/${prefix}-*"]
  operator_role         = "arn:aws:iam::${local.account}:role/${local.runtime_prefix}-prover-operator"
  verifier_role         = "arn:aws:iam::${local.account}:role/${local.deployment_shared_names.signatureVerifierRole}"
  operator_policy       = "arn:aws:iam::aws:policy/AWSLambdaManagedEC2ResourceOperator"
  runtime_boundary_arn  = "arn:aws:iam::${local.account}:policy/${local.prefix}-runtime"
  verifier_boundary_arn = "arn:aws:iam::${local.account}:policy/${local.deployment_shared_names.signatureVerifierPermissionsBoundary}"
  email_paths           = [for name in ["invariant-email", "ops-actionable-email"] : "arn:aws:ssm:${local.region}:${local.account}:parameter/${local.deployment_target.stateNamespace}/observability/${name}"]
  app_services          = ["lambda:*", "states:*", "cloudfront:*", "apigateway:*", "dynamodb:*", "sqs:*", "sns:*", "logs:*", "cloudwatch:*", "events:*"]
  reads                 = ["acm:Describe*", "acm:List*", "lambda:Get*", "lambda:List*", "states:Describe*", "states:List*", "states:ValidateStateMachineDefinition", "cloudfront:DescribeFunction", "cloudfront:Get*", "cloudfront:List*", "apigateway:GET", "dynamodb:Describe*", "dynamodb:List*", "sqs:GetQueue*", "sqs:List*", "sns:Get*", "sns:List*", "logs:Describe*", "logs:List*", "logs:GetLogDelivery", "cloudwatch:Describe*", "cloudwatch:GetDashboard", "cloudwatch:List*", "events:Describe*", "events:List*", "ec2:Describe*", "ssm:DescribeParameters", "ssm:ListTagsForResource", "iam:GetRole*", "iam:GetPolicy*", "iam:List*", "kms:DescribeKey", "kms:GetKey*", "kms:GetPublicKey", "kms:List*"]
  ecr_read              = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:DescribeImages", "ecr:DescribeImageSigningStatus", "ecr:GetDownloadUrlForLayer", "ecr:GetRepositoryPolicy"]
  build_io = { for role in keys(local.role_names) : role => concat([
    { Effect = "Allow", Action = ["codeconnections:UseConnection", "codestar-connections:UseConnection"], Resource = aws_codeconnections_connection.source[0].arn },
    { Effect = "Allow", Action = ["s3:GetBucketLocation", "s3:GetBucketVersioning", "s3:GetBucketAcl"], Resource = local.artifact },
    { Effect = "Allow", Action = ["kms:GenerateDataKey*", "kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:DescribeKey"], Resource = aws_kms_key.app_pipeline_artifacts[0].arn }
    ], role == "pipeline" ? [] : [
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = [for stage, project in local.projects : "arn:aws:logs:${local.region}:${local.account}:log-group:/aws/codebuild/${local.project_names[stage]}:*" if project.role == role] }
  ]) }
  artifact_inputs  = { image = ["Source"], plan = ["Source", "Image", "Applied"], apply = ["Source", "Plan", "StaticSite", "Applied"], pipeline = ["Source", "Image", "Plan", "StaticSite", "Applied"] }
  artifact_outputs = { image = ["Image"], plan = ["Plan", "StaticSite"], apply = ["Applied"], pipeline = ["Source"] }
  artifacts_io = { for role in keys(local.role_names) : role => [
    { Effect = "Allow", Action = ["s3:GetObject", "s3:GetObjectVersion"], Resource = [for name in local.artifact_inputs[role] : "${local.artifact}/*/${name}/*"] },
    { Effect = "Allow", Action = ["s3:PutObject"], Resource = [for name in local.artifact_outputs[role] : "${local.artifact}/*/${name}/*"] }
  ] }
  terraform_read = [
    { Effect = "Allow", Action = ["s3:ListBucket"], Resource = local.state_bucket },
    { Effect = "Allow", Action = ["s3:GetObject"], Resource = local.state_object },
    { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = local.lock_object },
    { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey", "kms:Encrypt", "kms:DescribeKey"], Resource = aws_kms_key.state.arn, Condition = { StringEquals = { "kms:ViaService" = "s3.${local.region}.amazonaws.com" } } },
    { Effect = "Allow", Action = ["ssm:GetParameter", "ssm:GetParameters"], Resource = "${local.parameter_prefix}/*" },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = "${trimsuffix(local.parameter_prefix, "/config")}/*_*", Condition = { StringEquals = { "aws:ResourceTag/ConfigClass" = "runtime-non-secret" } } },
    { Effect = "Allow", Action = local.ecr_read, Resource = local.prover_repo_arn }
  ]
  machine_grants = {
    pipeline = [{ Effect = "Allow", Action = ["codebuild:StartBuild", "codebuild:BatchGetBuilds"], Resource = values(local.project_arns) }]
    image = [
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
      { Effect = "Allow", Action = concat(local.ecr_read, ["ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage"]), Resource = [local.prover_repo_arn, "${local.prover_repo_arn}-cache"] },
      { Effect = "Allow", Action = ["ecr:DescribeImageScanFindings"], Resource = local.prover_repo_arn },
      { Effect = "Allow", Action = ["signer:SignPayload"], Resource = local.signer_arn }
    ]
    plan = concat(local.terraform_read, [
      { Effect = "Allow", Action = local.reads, Resource = "*" },
      { Effect = "Allow", Action = ["s3:GetBucket*", "s3:GetEncryptionConfiguration", "s3:GetLifecycleConfiguration", "s3:GetAccelerateConfiguration", "s3:GetReplicationConfiguration", "s3:ListTagsForResource", "s3:ListBucket"], Resource = [local.frontend, local.proofs] },
      { Effect = "Deny", Action = ["s3:*", "kms:*"], Resource = [local.state_bucket, "${local.state_bucket}/*", aws_kms_key.state.arn], Condition = { ArnNotEquals = { "codebuild:ProjectArn" = local.project_arns.Plan } } },
      { Effect = "Deny", NotAction = [
        "sts:GetCallerIdentity", "codeconnections:UseConnection", "codestar-connections:UseConnection", "logs:CreateLogStream", "logs:PutLogEvents",
        "s3:GetBucket*", "s3:GetObject", "s3:GetObjectVersion", "kms:Decrypt", "kms:DescribeKey", "kms:GetPublicKey", "kms:Sign",
        "cloudfront:GetPublicKey", "cloudfront:GetKeyGroup", "ec2:DescribeInstances", "states:DescribeStateMachine",
        "lambda:GetFunction*", "lambda:GetCapacityProvider", "lambda:GetEventSourceMapping", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer",
        "iam:GetRole*", "iam:GetPolicy*", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies", "events:PutEvents"
      ], Resource = "*", Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Smoke } } },
      { Effect = "Allow", Action = ["ssm:GetParametersByPath"], Resource = flatten([for path in local.email_paths : [path, "${path}/*"]]), Condition = { BoolIfExists = { "ssm:Recursive" = "false" } } },
      { Effect = "Allow", Action = ["kms:Decrypt"], Resource = "*", Condition = { StringEquals = { "kms:ViaService" = "ssm.${local.region}.amazonaws.com", "kms:EncryptionContext:PARAMETER_ARN" = [for path in local.email_paths : "${path}/endpoint"] } } },
      { Effect = "Allow", Action = ["events:PutEvents"], Resource = "arn:aws:events:${local.region}:${local.account}:event-bus/default", Condition = { StringEquals = { "events:source" = "stark-ballot.observability", "events:detail-type" = "Accepted Deployment" }, ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Smoke } } },
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
      { Effect = "Allow", Action = ["signer:GetRevocationStatus"], Resource = [local.signer_arn, "arn:aws:signer:${local.region}:${local.account}:/signing-jobs/*"] },
      { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = "${local.secret_prefix}/expected-origin-verify-header", Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Plan } } },
      { Effect = "Allow", Action = ["s3:PutObject"], Resource = "${local.artifact}/lambda/*", Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Plan } } },
      { Effect = "Allow", Action = ["s3:GetObjectVersion"], Resource = "${local.artifact}/lambda/*" }
      ], var.deployment_environment == "develop" ? [{
        Effect    = "Allow", Action = ["kms:Sign"], Resource = "arn:aws:kms:${local.region}:${local.account}:key/*",
        Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Smoke }, StringEquals = { "kms:SigningAlgorithm" = "RSASSA_PKCS1_V1_5_SHA_256" }, "ForAnyValue:StringEquals" = { "kms:ResourceAliases" = "alias/${local.runtime_prefix}-operator-gate-${jsondecode(file("${path.module}/../app/develop-operator-gate-keyset.json")).issuerGeneration}" } }
    }] : [])
    apply = concat(local.terraform_read, [
      { Effect = "Allow", Action = concat(local.app_services, [
        for action in local.reads : action if !contains(local.app_services, "${split(":", action)[0]}:*")
      ]), Resource = "*" },
      { Effect = "Allow", Action = ["s3:*"], Resource = [local.frontend, "${local.frontend}/*", local.proofs] },
      { Effect = "Allow", Action = ["s3:GetObjectVersion"], Resource = "${local.artifact}/lambda/*" },
      { Effect = "Allow", Action = ["s3:PutObject"], Resource = local.state_object },
      { Effect = "Allow", Action = ["ssm:PutParameter", "ssm:DeleteParameter", "ssm:AddTagsToResource", "ssm:RemoveTagsFromResource"], Resource = "${trimsuffix(local.parameter_prefix, "/config")}/*" },
      { Effect = "Allow", Action = ["iam:CreateRole", "iam:PutRolePermissionsBoundary"], Resource = local.runtime_role_patterns, Condition = { StringEquals = { "iam:PermissionsBoundary" = local.runtime_boundary_arn } } },
      { Effect = "Allow", Action = ["iam:CreateRole", "iam:PutRolePermissionsBoundary"], Resource = local.operator_role, Condition = { StringEquals = { "iam:PermissionsBoundary" = local.operator_policy } } },
      { Effect = "Allow", Action = ["iam:CreateRole", "iam:PutRolePermissionsBoundary"], Resource = local.verifier_role, Condition = { StringEquals = { "iam:PermissionsBoundary" = local.verifier_boundary_arn } } },
      { Effect = "Allow", Action = ["iam:TagRole", "iam:UntagRole", "iam:DeleteRole", "iam:DeleteRolePolicy", "iam:DetachRolePolicy"], Resource = local.runtime_role_patterns },
      { Effect = "Allow", Action = ["iam:PutRolePolicy", "iam:UpdateAssumeRolePolicy", "iam:UpdateRole", "iam:UpdateRoleDescription"], Resource = local.runtime_role_patterns, Condition = { ArnEquals = { "iam:PermissionsBoundary" = [local.runtime_boundary_arn, local.verifier_boundary_arn, local.operator_policy] } } },
      { Effect = "Allow", Action = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey", "kms:GenerateDataKeyWithoutPlaintext"], Resource = "arn:aws:kms:${local.region}:${local.account}:key/*", Condition = {
        StringEquals = { "kms:ViaService" = "dynamodb.${local.region}.amazonaws.com", "aws:ResourceTag/StateScope" = "app" }
        StringLike   = { "kms:EncryptionContext:aws:dynamodb:tableName" = "${local.runtime_prefix}-*" }
      } },
      { Effect = "Allow", Action = ["kms:CreateGrant"], Resource = "arn:aws:kms:${local.region}:${local.account}:key/*", Condition = { Bool = { "kms:GrantIsForAWSResource" = "true" }, StringEquals = { "kms:ViaService" = "dynamodb.${local.region}.amazonaws.com", "aws:ResourceTag/StateScope" = "app" } } },
      { Effect = "Allow", Action = ["iam:AttachRolePolicy"], Resource = local.operator_role, Condition = { ArnEquals = { "iam:PolicyARN" = local.operator_policy } } },
      { Effect = "Allow", Action = ["iam:PassRole"], Resource = local.runtime_role_patterns, Condition = { StringEquals = { "iam:PassedToService" = ["lambda.amazonaws.com", "states.amazonaws.com"] } } },
      { Effect = "Allow", Action = ["iam:CreateServiceLinkedRole"], Resource = "arn:aws:iam::${local.account}:role/aws-service-role/lambda.amazonaws.com/AWSServiceRoleForLambda", Condition = { StringEquals = { "iam:AWSServiceName" = "lambda.amazonaws.com" } } },
      { Effect = "Allow", Action = ["kms:CreateKey"], Resource = "*", Condition = { StringEquals = { "aws:RequestTag/StateScope" = "app" } } },
      { Effect = "Allow", Action = ["kms:PutKeyPolicy", "kms:TagResource", "kms:UntagResource", "kms:EnableKey*", "kms:DisableKey*", "kms:CreateAlias", "kms:UpdateAlias", "kms:DeleteAlias", "kms:UpdateKeyDescription", "kms:ScheduleKeyDeletion"], Resource = "arn:aws:kms:${local.region}:${local.account}:key/*", Condition = { StringEquals = { "aws:ResourceTag/StateScope" = "app" } } },
      { Effect = "Allow", Action = ["kms:CreateAlias", "kms:UpdateAlias", "kms:DeleteAlias"], Resource = "arn:aws:kms:${local.region}:${local.account}:alias/${local.runtime_prefix}-*" }
    ])
  }
}
resource "aws_iam_role_policy" "machine" {
  for_each = local.role_names
  name     = "delivery"
  role     = aws_iam_role.machine[each.key].id
  policy   = jsonencode({ Version = "2012-10-17", Statement = concat(local.build_io[each.key], local.artifacts_io[each.key], local.machine_grants[each.key]) })
}
resource "aws_iam_policy" "apply_boundary" {
  name = "${local.prefix}-apply-boundary"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "*", Resource = "*" },
    { Effect = "Deny", Action = ["ssm:GetParameter*", "ssm:PutParameter", "ssm:DeleteParameter*", "ssm:AddTagsToResource", "ssm:RemoveTagsFromResource"], Resource = "arn:aws:ssm:${local.region}:${local.account}:parameter${local.deployment_shared_names.runtimeSecretReferencePrefix}/*" },
    { Effect = "Deny", Action = ["ssm:PutParameter", "ssm:DeleteParameter*", "ssm:AddTagsToResource", "ssm:RemoveTagsFromResource"], Resource = "${local.parameter_prefix}/*" },
    { Effect = "Deny", Action = ["iam:CreateRole", "iam:PutRolePermissionsBoundary"], Resource = local.operator_role, Condition = { ArnNotEquals = { "iam:PermissionsBoundary" = local.operator_policy } } },
    { Effect = "Deny", Action = ["iam:CreateRole", "iam:PutRolePermissionsBoundary"], Resource = local.verifier_role, Condition = { ArnNotEquals = { "iam:PermissionsBoundary" = local.verifier_boundary_arn } } },
    { Effect = "Deny", NotAction = ["logs:CreateLogStream", "logs:PutLogEvents", "codeconnections:UseConnection", "codestar-connections:UseConnection", "s3:GetObject*", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket", "s3:GetBucket*", "kms:Decrypt", "kms:DescribeKey", "cloudfront:CreateInvalidation", "cloudfront:GetInvalidation", "sts:GetCallerIdentity"], Resource = "*", Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Static } } },
    { Effect = "Deny", Action = ["s3:*"], Resource = [local.state_bucket, "${local.state_bucket}/*", "${local.artifact}/*/Plan/*", "${local.artifact}/lambda/*"], Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Static } } },
    { Effect = "Deny", Action = ["s3:PutObject*"], NotResource = "${local.frontend}/*", Condition = { ArnEquals = { "codebuild:ProjectArn" = local.project_arns.Static } } },
    { Effect = "Deny", Action = ["iam:*"], Resource = concat(values(local.role_arns), ["arn:aws:iam::${local.account}:policy/${local.prefix}-*", "arn:aws:iam::${local.account}:role/aws-reserved/*", "arn:aws:iam::${local.account}:role/${local.runtime_prefix}-gateway-logs"]) },
    { Effect = "Deny", Action = ["iam:DeleteRolePermissionsBoundary", "iam:CreatePolicyVersion", "iam:SetDefaultPolicyVersion", "iam:CreateAccessKey", "iam:CreateUser", "iam:CreatePolicy", "sts:AssumeRole", "codebuild:Start*", "codepipeline:*", "organizations:*", "account:*", "kms:Sign", "sns:SetSMSAttributes", "logs:PutAccountPolicy", "logs:DeleteAccountPolicy", "cloudwatch:PutManagedInsightRules", "dynamodb:UpdateGlobalTableSettings", "s3:PutAccountPublicAccessBlock", "ecr:PutRegistry*", "ecr:PutSigningConfiguration", "lambda:PutAccount*"], Resource = "*" },
    { Effect = "Deny", Action = ["dynamodb:BatchGetItem", "dynamodb:BatchWriteItem", "dynamodb:DeleteItem", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:Scan", "dynamodb:UpdateItem", "dynamodb:Transact*", "dynamodb:PartiQL*", "dynamodb:ExecuteStatement", "dynamodb:ExecuteTransaction"], Resource = "*" },
    { Effect = "Deny", Action = ["apigateway:PATCH", "apigateway:PUT", "apigateway:DELETE", "apigateway:POST"], Resource = "arn:aws:apigateway:*::/account" },
    { Effect = "Deny", NotAction = ["s3:ListBucket", "s3:GetBucketLocation"], Resource = local.state_bucket },
    { Effect = "Deny", Action = ["s3:GetObject*", "s3:PutObject*", "s3:DeleteObject*"], NotResource = [local.state_object, local.lock_object, "${local.artifact}/*", "${local.frontend}/*"] },
    { Effect = "Deny", Action = ["s3:DeleteObject*"], Resource = local.state_object },
    { Effect = "Deny", Action = ["kms:PutKeyPolicy", "kms:CreateGrant", "kms:ScheduleKeyDeletion", "kms:DisableKey", "kms:TagResource", "kms:UntagResource"], Resource = "*", Condition = { "ForAnyValue:StringEquals" = { "kms:ResourceAliases" = [var.state_kms_alias, local.app_artifact_kms_alias] } } }
  ] })
}

resource "aws_iam_policy" "runtime_boundary" {
  name = "${local.prefix}-runtime"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["lambda:InvokeFunction", "dynamodb:GetItem", "dynamodb:Scan", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:ConditionCheckItem", "dynamodb:DescribeTable", "states:DescribeExecution", "states:StartExecution", "states:StopExecution", "sqs:SendMessage", "sqs:ReceiveMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility", "sqs:DeleteMessage", "logs:CreateLogStream", "logs:PutLogEvents", "logs:*LogDelivery", "logs:ListLogDeliveries", "logs:DescribeLogGroups", "logs:DescribeResourcePolicies", "logs:PutResourcePolicy", "kms:Decrypt", "kms:DescribeKey", "kms:GenerateDataKey", "kms:Encrypt", "kms:ReEncrypt*"], Resource = "*" },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = "${local.parameter_prefix}/*" },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = "${trimsuffix(local.parameter_prefix, "/config")}/*_*", Condition = { StringEquals = { "aws:ResourceTag/ConfigClass" = "runtime-non-secret" } } },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = [for name in ["session-capability-secret", "vote-secret-encryption-key", "expected-origin-verify-header", "log-ip-hash-salt"] : "${local.secret_prefix}/${name}"] },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = "${local.secret_prefix}/turnstile-secret-key", Condition = { ArnEquals = { "aws:PrincipalArn" = "arn:aws:iam::${local.account}:role/${local.runtime_prefix}-api-role" } } },
    { Effect = "Allow", Action = ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject", "s3:ListBucket"], Resource = [local.proofs, "${local.proofs}/sessions/*"] }
  ] })
}
