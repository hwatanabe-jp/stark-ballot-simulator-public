moved {
  from = aws_lambda_function.target["semaphore_janitor"]
  to   = aws_lambda_function.target["ops_ledger_writer"]
}

moved {
  from = aws_cloudwatch_log_group.target_lambdas["semaphore_janitor"]
  to   = aws_cloudwatch_log_group.target_lambdas["ops_ledger_writer"]
}

moved {
  from = aws_iam_role.target_lambda["semaphore_janitor"]
  to   = aws_iam_role.target_lambda["ops_ledger_writer"]
}

moved {
  from = aws_cloudwatch_metric_alarm.target_lambda_throttles["semaphore_janitor"]
  to   = aws_cloudwatch_metric_alarm.target_lambda_throttles["ops_ledger_writer"]
}

moved {
  from = aws_iam_role_policy.target_lambda_semaphore_janitor
  to   = aws_iam_role_policy.target_lambda_ops_ledger_writer
}

moved {
  from = aws_cloudwatch_metric_alarm.target_lambda_errors_semaphore_janitor
  to   = aws_cloudwatch_metric_alarm.target_lambda_errors_ops_ledger_writer
}
