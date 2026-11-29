locals {
  storage_retention_by_environment = {
    develop = {
      state_noncurrent_days               = 90
      app_pipeline_artifact_days          = 30
      app_codebuild_log_days              = 180
      incomplete_multipart_retention_days = 7
    }
    main = {
      state_noncurrent_days               = 365
      app_pipeline_artifact_days          = 90
      app_codebuild_log_days              = 365
      incomplete_multipart_retention_days = 7
    }
  }

  storage_retention = local.storage_retention_by_environment[var.deployment_environment]
}
