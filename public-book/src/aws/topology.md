# データ配置と保存先

DynamoDB は集計の状態を、S3 は入力と生成された証拠を保持します。このページは、それぞれの保存内容と、プローバーのネットワーク配置を示します。ブラウザを閉じても、受け付けた集計作業とその状態は AWS 側に残ります。集計完了時に対応する証拠を読み出せるよう、両者を `sessionId` と `finalizationId` で結び付けます。

## DynamoDB の状態レコード

sessions table のパーティションキーは文字列の `sessionId` です。作成時に固定する選挙情報、投票で変わる掲示板、集計の状態、検証結果は別のレコードに保存します。別々のワーカーが更新するときに、担当外の情報まで上書きしないためです。

| レコード             | sessions table のキー例                                  | 保持する内容                                                                           |
| -------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| セッションの識別情報 | `{sessionId}`                                            | `SESSION_IDENTITY`。選挙設定、`electionId`、`logId`、作成時刻                          |
| 投票中の状態         | `VOTING#{sessionId}`                                     | `SESSION_VOTING`。掲示板ルートの履歴、ボット票数、利用者の参加、最終活動時刻、revision |
| 集計の状態           | `FINALIZATION_CURRENT#{sessionId}` / `FINALIZATION#...`  | 現在の集計へのポインターと、各集計の状態                                               |
| 検証と証拠の状態     | `VERIFICATION#...` / `OBSERVATION#...` / `BITMAP#...`    | 検証結果、ブラウザの観測、検証済みビットマップ                                         |
| AWS上の保存場所      | `FINALIZATION_RUNTIME#...` / `VERIFICATION_DELIVERY#...` | Step Functions の情報、`s3BundleKey`、`s3ReportKey` など                               |

votes table は `(sessionId, voteIndex)` の複合キーを使い、`voteId`、暗号化した選択肢と乱数、コミットメント、時刻、`rootAtCast`、`isUserVote`、`expiresAt` を保持します。これらのテーブルを読み書きするのは、API とワーカーです。それぞれの IAM 権限を使います。

期限のあるセッション関連レコードは用途に応じて `expiresAt` を持ちます。レシート掲示板の全体カウンターは独立した TTL なしのレコードです。API のレート制限には、別の RateLimitEvents / RateLimitCounters テーブルを PAY_PER_REQUEST で使います。GPU 関数の同時実行は[実行環境の設定](async-prover.md#容量待ちと関数の開始条件)に従います。

本番環境は Terraform が管理する primary の sessions / votes の組を参照します。develop では、[休止を伴うアプリ復旧経路](terraform.md#dynamodb-復旧先の切替)で replacement の組へ切り替えられます。保存先は配備の設定で決まり、テーブルを使うワーカーは、すべて同じ組を参照します。

## S3 の入力と成果物

証明ファイルの保存先は非公開・バージョニング有効の S3 バケットです。サーバー側暗号化は AES256 を使います。ライフサイクルは、現在版を 7 日で失効させ、旧版になってから 7 日後に削除の対象にします。失効した現在版の実体は旧版として残るため、実体の削除は二つの期間の後になります。削除は S3 が非同期に行います。

一回の集計のファイルは、次の同じ接頭辞にまとめます。

```text
sessions/{sessionId}/{finalizationId}/
```

AWS では `S3_PROOF_PREFIX=sessions/` が Terraform と実行時検証の共通条件です。API、dispatcher、writer、verification worker は、別の集計のファイルを読み込まないよう、保存キーがこの形式と対象の識別子に一致することを確認します。

`input.json` はプローバーへの非公開入力です。プローバーが生成する `*-receipt.json` と `*-output.json` は host の中間出力で、それぞれ配布用の `receipt.json` と `journal.json` の元になります。配布用 ZIP の中身と、外に残すビットマップなどのファイルは[バンドル構造](../verification/bundle-structure.md)で定義しています。

API が配布するのは、[公開境界](../verification/public-boundary.md)で許可した種類のファイルです。S3 から返す際にも、ファイルの種類とセッション権限を確認します。

## プローバーの VPC 配置

GPU プローバーのインスタンスは、Foundation が管理する VPC に配置します。develop も同じネットワーク構成を使います。API Gateway、通常の Lambda、DynamoDB、S3、CloudFront は VPC 外のマネージドサービスとして動きます。

VPC の範囲は `10.42.0.0/20` です。利用可能な最初の二つの AZ に、それぞれ `10.42.0.0/24` と `10.42.1.0/24` のパブリックサブネットを置きます。AZ の末尾文字は固定せず、Terraform が取得した値を使います。

```mermaid
flowchart TB
  P["GPU インスタンス"] --> G["Internet Gateway"]
  G --> E["ECR：イメージ取得"]
  G --> S["S3：入力・証拠"]
  G --> L["CloudWatch Logs"]
```

セキュリティグループは受信の規則を持たないため、パブリック IP があっても、外部から始まる接続は成立しません。送信は、`0.0.0.0/0` への全プロトコル・全ポートを許可しています。プローバーが使う送信先は ECR、S3、ログなどですが、許可の範囲はそれより広くなっています。

<!-- source: packages/domain/src/types/sessionRecords.ts, packages/aws-adapters/src/store/dynamoSessionStore.ts, packages/aws-adapters/src/finalize/artifact-key-layout.ts, infra/terraform/app, infra/terraform/foundation, infra/docker/entrypoint.sh -->
