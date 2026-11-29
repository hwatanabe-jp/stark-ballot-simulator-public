variable "aws_region" {
  description = "AWS Region for bootstrap resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}-[a-z]+-[0-9]{1}$", var.aws_region))
    error_message = "aws_region must be a valid AWS region name."
  }
}

variable "aws_account_id" {
  description = "Expected AWS account ID for the selected account alias."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit AWS account ID."
  }
}

variable "account_alias" {
  description = "Target AWS account alias, for example stark-dev."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,62}$", var.account_alias))
    error_message = "account_alias must be a lowercase account alias."
  }
}

variable "deployment_environment" {
  description = "Deployment environment name carried in the state identity."
  type        = string

  validation {
    condition     = contains(["develop", "main"], var.deployment_environment)
    error_message = "deployment_environment must be develop or main."
  }
}

variable "state_scope" {
  description = "Terraform state scope. This bootstrap root supports bootstrap only."
  type        = string

  validation {
    condition     = var.state_scope == "bootstrap"
    error_message = "infra/terraform/bootstrap supports only the bootstrap state scope."
  }
}

variable "project_name" {
  description = "Project name used for names and tags."
  type        = string
}

variable "state_bucket_name" {
  description = "S3 bucket name for Terraform remote state."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.state_bucket_name)) && !can(regex("\\.\\.", var.state_bucket_name))
    error_message = "state_bucket_name must be a valid S3 bucket name."
  }
}

variable "state_backend_key" {
  description = "Expected S3 backend key for this bootstrap state."
  type        = string
}

variable "state_kms_alias" {
  description = "KMS alias name used by the Terraform backend."
  type        = string

  validation {
    condition     = can(regex("^alias/[A-Za-z0-9/_-]+$", var.state_kms_alias))
    error_message = "state_kms_alias must be a KMS alias such as alias/example."
  }
}

variable "backend_principal_arns" {
  description = "IAM principal ARNs allowed to use the bootstrap backend before deploy roles exist."
  type        = list(string)

  validation {
    condition = length(var.backend_principal_arns) > 0 && alltrue([
      for arn in var.backend_principal_arns :
      can(regex("^arn:aws:iam::${var.aws_account_id}:role/[A-Za-z0-9+=,.@_/-]+$", arn))
    ])
    error_message = "backend_principal_arns must contain only IAM role ARNs from the selected account, with at least one principal."
  }
}
