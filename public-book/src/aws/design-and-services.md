# AWS サービスの役割分担

投票受付は入力を検証・保存してレシートを返し、証明生成は保存済みの入力を使って長時間の計算を実行します。必要な資源と失敗時の対応が異なるため、それぞれ別の AWS サービスで処理します。このページは担当の一覧で、流れと数値は各ページが定義します。

| 役割                 | 担当                                                           | 詳細                                                                               |
| -------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| API の処理           | `public-api` Lambda、DynamoDB                                  | [実行環境とリクエスト境界](runtime-boundary.md)、[データ配置と保存先](topology.md) |
| 証明生成の起動と監視 | SQS、`proof-dispatcher`、Step Functions                        | [非同期プローバー](async-prover.md)                                                |
| 証明生成             | Lambda Managed Instances の GPU 関数                           | [非同期プローバー](async-prover.md)                                                |
| 結果の保存と定期整合 | `finalization-writer` Lambda                                   | [非同期プローバー](async-prover.md)                                                |
| レシートの検証       | SQS、`verification-worker` Lambda                              | [検証ワーカー](verification-worker.md)                                             |
| コンテナの署名の検証 | `image-signature-verifier` Lambda                              | [コンテナイメージの署名検証](image-signing.md)                                     |
| 配備                 | Bootstrap、Foundation、App の Terraform と配備用のパイプライン | [Terraform とデプロイ管理](terraform.md)                                           |

## Lambda による API 処理

`public-api` Lambda は、投票、集計の受付、集計状態の取得、証拠の配信を担当します。DynamoDB がセッションと投票の状態を保持するので、どの実行個体でも次の要求を処理できます。

証明生成を始める要求に対しては、API が入力と作業状態を保存し、SQS に作業を登録して `202 Accepted` を返します。この応答が示すのは要求の受付です。計算の結果は、集計状態の取得で確認します。

## GPU 関数による証明生成

Lambda Managed Instances は `g4dn.xlarge` の T4 上で x86_64 のプローバーを実行します。関数には 12 GiB のメモリを割り当てます。実行環境は通常 0〜2 個で、それぞれが一度に一つの集計を処理します。

この分担により、計算資源が埋まっていても API は保存済みの集計状態を返せます。待機、開始、取消、重複配送を含む遷移は[非同期プローバー](async-prover.md)で説明します。

## 検証ワーカーによるレシート検証

証明の生成と検証は別の処理です。検証要求は専用の SQS キュー `verification-work` に入り、`verification-worker` Lambda が Rust の `verifier-service` を呼び出します。キューを分けているため、計算を待つ作業と、できあがった証拠を検証する作業の滞留を別々に調べられます。流れは[検証ワーカー](verification-worker.md)で説明します。

<!-- source: infra/terraform/app, infra/terraform/foundation, infra/terraform/bootstrap, infra/lambdas/proof-dispatcher, infra/lambdas/verification-worker, packages/application/src/finalize/usecases/finalize-async.ts, infra/docker/entrypoint.sh -->
