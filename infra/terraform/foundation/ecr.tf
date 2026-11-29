resource "aws_ecr_repository" "prover" {
  name                 = local.prover_repository_name
  image_tag_mutability = "IMMUTABLE"

  encryption_configuration {
    encryption_type = "AES256"
  }

  image_scanning_configuration {
    scan_on_push = true
  }

  lifecycle {
    prevent_destroy = true
  }

  tags = local.common_tags
}

# ECR evaluates push order asynchronously; in-use images have no exemption.
resource "aws_ecr_lifecycle_policy" "images" {
  for_each = {
    prover = aws_ecr_repository.prover.name
  }
  repository = each.value
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Retain the twenty newest pushed images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 20
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_ecr_repository" "prover_cache" {
  name                 = "${aws_ecr_repository.prover.name}-cache"
  image_tag_mutability = "MUTABLE"
  encryption_configuration { encryption_type = "AES256" }
  tags = local.common_tags
}

resource "aws_ecr_lifecycle_policy" "prover_cache" {
  repository = aws_ecr_repository.prover_cache.name
  policy = jsonencode({ rules = [{
    rulePriority = 1
    description  = "Expire superseded untagged build cache images"
    selection    = { tagStatus = "untagged", countType = "sinceImagePushed", countUnit = "days", countNumber = 3 }
    action       = { type = "expire" }
  }] })
}

resource "aws_ecr_repository_policy" "lambda_pull" {
  repository = aws_ecr_repository.prover.name
  policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" },
    Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
    Condition = {
      StringEquals = { "aws:SourceAccount" = var.aws_account_id }
      ArnLike      = { "aws:SourceArn" = ["arn:aws:lambda:${var.aws_region}:${var.aws_account_id}:function:${local.deployment_shared_names.proverFunction}", "arn:aws:lambda:${var.aws_region}:${var.aws_account_id}:function:${local.deployment_shared_names.proverFunction}:*"] }
    }
  }] })
}
