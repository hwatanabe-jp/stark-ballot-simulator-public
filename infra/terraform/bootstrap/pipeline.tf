locals {
  prefix        = "sbs-${var.account_alias}-${var.deployment_environment}"
  pipeline_name = local.app_lane_authority.names.pipeline
  target_key    = local.deployment_target.targetKey
  projects = {
    Image  = { role = "image", spec = "prover-image", timeout = 90 }
    Plan   = { role = "plan", spec = "plan", timeout = 90 }
    Apply  = { role = "apply", spec = "apply", timeout = 90 }
    Static = { role = "apply", spec = "static", timeout = 30 }
    Smoke  = { role = "plan", spec = "smoke", timeout = 100 }
  }
  stages          = concat(["Image", "Plan"], var.deployment_environment == "main" ? ["Approval"] : [], ["Apply", "Static", "Smoke"])
  inputs          = { Image = ["Source"], Plan = ["Source", "Image"], Apply = ["Source", "Plan"], Static = ["Source", "StaticSite", "Applied"], Smoke = ["Source", "Applied"] }
  outputs         = { Image = ["Image"], Plan = ["Plan", "StaticSite"], Apply = ["Applied"], Static = [], Smoke = [] }
  account         = var.aws_account_id
  region          = var.aws_region
  project_names   = { for stage, project in local.projects : stage => "${local.prefix}-${lower(stage)}" }
  role_names      = { for role in ["image", "plan", "apply", "pipeline"] : role => "${local.prefix}-delivery-${role}" }
  role_arns       = { for role, name in local.role_names : role => "arn:aws:iam::${local.account}:role/${name}" }
  project_arns    = { for stage, name in local.project_names : stage => "arn:aws:codebuild:${local.region}:${local.account}:project/${name}" }
  prover_repo_arn = "arn:aws:ecr:${local.region}:${local.account}:repository/${local.deployment_shared_names.proverRepository}"
  signer_arn      = "arn:aws:signer:${local.region}:${local.account}:/signing-profiles/${local.deployment_shared_names.signerProfile}"
}

resource "aws_codeconnections_connection" "source" {
  count         = 1
  name          = local.prefix
  provider_type = "GitHub"
  tags          = merge(local.common_tags, { Name = local.prefix })

  lifecycle { prevent_destroy = true }
}

resource "aws_iam_role" "machine" {
  for_each = local.role_names
  name     = each.value
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [merge({
    Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = each.key == "pipeline" ? "codepipeline.amazonaws.com" : "codebuild.amazonaws.com" }
    }, each.key == "pipeline" ? {} : { Condition = {
      StringEquals = { "aws:SourceAccount" = local.account }
      ArnEquals    = { "aws:SourceArn" = [for stage, project in local.projects : local.project_arns[stage] if project.role == each.key] }
  } })] })
  permissions_boundary = each.key == "apply" ? aws_iam_policy.apply_boundary.arn : null
  tags                 = local.common_tags
}

resource "aws_cloudwatch_log_group" "build" {
  for_each          = local.projects
  name              = "/aws/codebuild/${local.project_names[each.key]}"
  retention_in_days = local.storage_retention.app_codebuild_log_days
  tags              = local.common_tags
}

resource "aws_codebuild_project" "delivery" {
  for_each       = local.projects
  name           = local.project_names[each.key]
  service_role   = aws_iam_role.machine[each.value.role].arn
  build_timeout  = each.value.timeout
  encryption_key = aws_kms_key.app_pipeline_artifacts[0].arn
  artifacts { type = "CODEPIPELINE" }
  source {
    type      = "CODEPIPELINE"
    buildspec = "infra/terraform/bootstrap/buildspec-${each.value.spec}.yml"
  }
  environment {
    compute_type    = each.key == "Image" ? "BUILD_GENERAL1_LARGE" : "BUILD_GENERAL1_MEDIUM"
    type            = "LINUX_CONTAINER"
    image           = each.key == "Image" ? "aws/codebuild/standard:8.0" : "aws/codebuild/amazonlinux-x86_64-standard:5.0"
    privileged_mode = each.key == "Image"
    dynamic "environment_variable" {
      for_each = {
        DEPLOYMENT_TARGET_KEY = local.target_key
        ARTIFACT_BUCKET       = aws_s3_bucket.app_pipeline_execution_artifacts[0].bucket
      }
      content {
        name  = environment_variable.key
        value = environment_variable.value
      }
    }
  }
  logs_config {
    cloudwatch_logs {
      status     = "ENABLED"
      group_name = aws_cloudwatch_log_group.build[each.key].name
    }
  }
  tags = local.common_tags
}

resource "aws_codepipeline" "development_app" {
  count          = 1
  name           = local.pipeline_name
  pipeline_type  = "V2"
  execution_mode = "QUEUED"
  role_arn       = aws_iam_role.machine["pipeline"].arn
  artifact_store {
    location = aws_s3_bucket.app_pipeline_execution_artifacts[0].bucket
    type     = "S3"
    encryption_key {
      id   = aws_kms_key.app_pipeline_artifacts[0].arn
      type = "KMS"
    }
  }
  variable {
    name        = "RequestedCommit"
    description = "Exact commit supplied with the Source revision override"
  }
  stage {
    name = "Source"
    action {
      name             = local.deployment_target.sourceAction
      category         = "Source"
      owner            = "AWS"
      provider         = "CodeStarSourceConnection"
      version          = "1"
      namespace        = "Revision"
      output_artifacts = ["Source"]
      configuration = {
        BranchName           = local.deployment_target.sourceBranch
        ConnectionArn        = aws_codeconnections_connection.source[0].arn
        FullRepositoryId     = local.deployment_target.repository
        DetectChanges        = "false"
        OutputArtifactFormat = "CODEBUILD_CLONE_REF"
      }
    }
  }
  dynamic "stage" {
    for_each = local.stages
    content {
      name = stage.value
      action {
        name             = stage.value
        category         = stage.value == "Approval" ? "Approval" : "Build"
        owner            = "AWS"
        provider         = stage.value == "Approval" ? "Manual" : "CodeBuild"
        version          = "1"
        input_artifacts  = lookup(local.inputs, stage.value, [])
        output_artifacts = lookup(local.outputs, stage.value, [])
        configuration = stage.value == "Approval" ? tomap({ CustomData = "Review the Terraform changes, commit, image digest and saved-plan checksum in the Plan build log for this execution." }) : tomap({
          ProjectName   = aws_codebuild_project.delivery[stage.value].name
          PrimarySource = "Source"
          EnvironmentVariables = jsonencode([
            { name = "REQUESTED_SOURCE_SHA", value = "#{variables.RequestedCommit}", type = "PLAINTEXT" },
            { name = "PIPELINE_SOURCE_SHA", value = "#{Revision.CommitId}", type = "PLAINTEXT" },
            { name = "EXECUTION_ID", value = "#{codepipeline.PipelineExecutionId}", type = "PLAINTEXT" }
          ])
        })
      }
    }
  }
  lifecycle {
    precondition {
      condition     = local.deployment_target_inputs_exact
      error_message = "Bootstrap variables must identify the selected deployment target and backend."
    }
  }
}
