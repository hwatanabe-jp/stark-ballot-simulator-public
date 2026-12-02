locals {
  actionable_dlq_queue_names = {
    prover       = aws_sqs_queue.prover_work_dlq.name
    verification = aws_sqs_queue.verification_work_dlq.name
  }

  actionable_work_queue_names = {
    prover       = aws_sqs_queue.prover_work.name
    verification = aws_sqs_queue.verification_work.name
  }
}

resource "aws_cloudwatch_metric_alarm" "actionable_dlq_depth" {
  for_each = local.actionable_dlq_queue_names

  alarm_name          = "${local.name_prefix}-actionable-${each.key}-work-dlq-depth"
  alarm_description   = "Actionable sustained visible-message detector for the ${each.key} DLQ. Preserve evidence and diagnose before any redrive or deletion."
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 300
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    QueueName = each.value
  }

  tags = local.common_tags
}

resource "aws_cloudwatch_metric_alarm" "actionable_work_queue_age" {
  for_each = local.actionable_work_queue_names

  alarm_name          = "${local.name_prefix}-actionable-${each.key}-work-oldest-message-age"
  alarm_description   = "Actionable sustained stalled-work detector for the ${each.key} queue. Preserve queue and owner-state evidence before proposing remediation."
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  metric_name         = "ApproximateAgeOfOldestMessage"
  namespace           = "AWS/SQS"
  period              = 300
  statistic           = "Maximum"
  threshold           = 900
  treat_missing_data  = "notBreaching"

  dimensions = {
    QueueName = each.value
  }

  tags = local.common_tags
}
