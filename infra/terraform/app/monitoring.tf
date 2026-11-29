locals {
  alarmed_dynamodb_tables = {
    sessions            = local.active_sessions_table_name
    votes               = local.active_votes_table_name
    rate_limit_events   = aws_dynamodb_table.rate_limit_events.name
    rate_limit_counters = aws_dynamodb_table.rate_limit_counters.name
  }
}

resource "aws_cloudwatch_metric_alarm" "dynamodb_read_throttle_events" {
  for_each = local.alarmed_dynamodb_tables

  alarm_name          = "${each.value}-read-throttle-events"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ReadThrottleEvents"
  namespace           = "AWS/DynamoDB"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    TableName = each.value
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "dynamodb_write_throttle_events" {
  for_each = local.alarmed_dynamodb_tables

  alarm_name          = "${each.value}-write-throttle-events"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "WriteThrottleEvents"
  namespace           = "AWS/DynamoDB"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    TableName = each.value
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "prover_work_dlq_depth" {
  alarm_name          = "${local.name_prefix}-prover-work-dlq-depth"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    QueueName = aws_sqs_queue.prover_work_dlq.name
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "verification_work_dlq_depth" {
  alarm_name          = "${local.name_prefix}-verification-work-dlq-depth"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    QueueName = aws_sqs_queue.verification_work_dlq.name
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "target_sfn_executions_failed" {
  alarm_name          = "${local.name_prefix}-target-sfn-executions-failed"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ExecutionsFailed"
  namespace           = "AWS/States"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    StateMachineArn = aws_sfn_state_machine.target_finalization.arn
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "target_sfn_executions_timed_out" {
  alarm_name          = "${local.name_prefix}-target-sfn-executions-timed-out"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ExecutionsTimedOut"
  namespace           = "AWS/States"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    StateMachineArn = aws_sfn_state_machine.target_finalization.arn
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "target_lambda_errors_proof_dispatcher" {
  alarm_name          = "${local.name_prefix}-proof-dispatcher-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.target["proof_dispatcher"].function_name
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "target_lambda_errors_finalization_writer" {
  alarm_name          = "${local.name_prefix}-finalization-writer-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.target["finalization_writer"].function_name
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "target_lambda_errors_ops_ledger_writer" {
  alarm_name          = "${local.name_prefix}-semaphore-janitor-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.target["ops_ledger_writer"].function_name
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "gpu_vcpu_usage" {
  alarm_name          = "${local.name_prefix}-gpu-vcpu-usage"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ResourceCount"
  namespace           = "AWS/Usage"
  period              = 60
  statistic           = "Maximum"
  threshold           = 16
  treat_missing_data  = "notBreaching"

  dimensions = {
    Class    = "G/OnDemand"
    Resource = "vCPU"
    Service  = "EC2"
    Type     = "Resource"
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "prover_function" {
  for_each            = toset(["Errors", "Throttles"])
  alarm_name          = "${local.prover_name}-${lower(each.key)}"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = each.key
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  dimensions          = { FunctionName = aws_lambda_function.prover.function_name }
  tags                = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "prover_resident_capacity" {
  alarm_name          = "${local.prover_name}-resident-capacity"
  alarm_description   = "Managed GPU instances have reported capacity continuously for 30 minutes."
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 30
  threshold           = 0
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "resident"
    expression  = "allocated + available"
    return_data = true
  }

  dynamic "metric_query" {
    for_each = { allocated = "vCPUAllocated", available = "vCPUAvailable" }
    content {
      id          = metric_query.key
      return_data = false
      metric {
        namespace   = "AWS/Lambda"
        metric_name = metric_query.value
        period      = 60
        stat        = "Minimum"
        dimensions = {
          CapacityProviderName = aws_lambda_capacity_provider.prover.name
          InstanceType         = "g4dn.xlarge"
        }
      }
    }
  }

  tags = local.common_tags
}
