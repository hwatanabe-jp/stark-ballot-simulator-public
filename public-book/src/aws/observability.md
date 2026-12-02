# 監視と障害調査

ログと監視は、要求の進捗、失敗の種類、デプロイとの前後関係を調べるために使います。たとえば、集計画面が `pending` のままになる原因には、未配送、計算枠の不足、処理の停止などがあります。

投票や集計の正しさは、証拠と必須チェックが決めます。監視が示すのは処理の状態で、グラフが平坦な期間は、利用がなかった可能性もあります。

## 検証結果と運用観測の分離

```mermaid
flowchart TB
  E["投票・掲示板・STARKの証拠"] --> C["必須チェック"]
  C --> V["画面の判定"]
  V -->|判定後の観測| L["ログ・メトリクス"]
  L --> O["運用者が原因を調査"]
```

画面の判定は[検証の判定規則](../verification/gating-logic.md)で確定し、監視へ一方向に伝えます。観測送信の失敗、logger の例外、CloudWatch の一時的な停止があっても、導出済みの判定は保持します。

## 観測対象とシグナル

待ち時間の原因を、処理ごとの観測から調べます。

| 調べる対象     | 使う観測                                       | 分かること                                       |
| -------------- | ---------------------------------------------- | ------------------------------------------------ |
| API Gateway    | 要求数、5xx、遅延、アクセスログ                | API への接続で失敗していないか                   |
| Lambda         | errors、throttles、アプリのイベント            | 処理が失敗したか、開始前に制限されたか           |
| DynamoDB       | 読取・書込の throttle                          | 状態の保存や取得が制限されていないか             |
| SQS            | 最古メッセージの経過時間、DLQ 件数             | 作業が滞留しているか、再試行を終えて隔離されたか |
| Step Functions | failed、timed out、実行履歴                    | 一連の集計処理がどこで終了したか                 |
| GPU Lambda     | Errors、Throttles、割当 vCPU、`prover_summary` | 実行失敗と計算資源の状態                         |
| 検証           | 失敗分類、必須チェックとの矛盾                 | 証拠の不一致か、判定処理自体の矛盾か             |
| デプロイ       | パイプラインの変化、Smoke が送る受入イベント   | 症状が変更の前後に現れたか                       |

ダッシュボードで調査対象を確認し、一回の投票操作を追う際は、アプリのイベント、AWS の観測、デプロイの記録を照合します。分散トレース（X-Ray / OpenTelemetry）とブラウザ RUM は構成していないため、経路の全体は、これらの記録を識別子でつないで追います。

## 構造化ログと安全な相関

### 出力元ごとのログ形式

ログの検索には、定義済みのイベントと値の集合を使います。TypeScript の discriminated union と実行時の許可リストが、受け入れる項目を決めます。

代表的なイベントは、受付後の `finalization_admitted`、古い配送などの `dispatch_dropped`、状態変化の `finalize_state_transition`、`queue_publish`、検証結果の `verification_run_summary`、`bundle_download_failed` です。

受付数を数える `finalization_admitted` は、共通の保存結果を観測する処理が、新しい `none → pending` を実際に保存した後だけ出します。固有フィールドは、長さと形式を制限した `finalization_id` です。保存失敗、冪等な再要求、競合で負けた更新は、受付の数に入りません。ただし、ログの配送は重複することがあります。完了率の集計は同じ ID を一つにまとめ、ダッシュボードの受付件数はイベントの数をそのまま数えます。

出力元によって JSON の包み方は違います。

| 出力元                     | 形式                                                                              |
| -------------------------- | --------------------------------------------------------------------------------- |
| 共通 logger を使う Lambda  | Lambda の JSON envelope の `message` オブジェクト内にアプリの記録を置く           |
| `image-signature-verifier` | 署名対象や認証情報を含めず、定義済みの結果・所要時間区分を出す                    |
| API Gateway                | 要求 ID、時刻、パスのテンプレート、ステータス、応答の長さと遅延などのアクセス記録 |
| Step Functions             | 実行データを含めない処理ログ                                                      |
| GPU prover                 | 開始・終了、結果、失敗分類、所要時間を持つ平坦な JSON                             |
| operations ledger          | 必要項目へ絞り、再検証した平坦な JSON                                             |

Lambda の metric filter は `$.message.*` の正確なフィールドを見ます。GPU の出力と台帳には外側の envelope がないので、検索でもこの違いを明示します。

### 相関キー

非同期処理が進む頃には、最初の HTTP 接続は終わっています。そのため、処理をつなぐ識別子には、保存した集計の ID を使います。

| キー                | 用途                                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `request_id`        | API Gateway が与えた、同じ同期要求内の識別子                         |
| `client_request_id` | 形式を制限した利用者入力。上記の信頼する ID と分離する               |
| `session_id_hash`   | session ID を、salt と用途別の区別を付けてハッシュした値。照合に使う |
| `finalization_id`   | キュー、Step Functions、GPU 関数、writer、検証 worker をつなぐ       |
| `deployment_id`     | 受入済みデプロイと稼働ログ・運用台帳をつなぐ                         |
| `app_source_sha`    | 制限された運用ログで、デプロイ証拠のソースに照合する                 |

非同期処理の主な照合キーは `session_id_hash` と `finalization_id` です。IP や保存接頭辞の照合が必要な場合も、実行時参照から解決した salt と用途ごとのドメイン分離を使います。salt を変更した前後のハッシュは、別の値として扱います。

### 観測イベントと台帳の記録制限

観測のために、秘密や個別資源へのアクセス手掛かりを増やさないようにします。アプリの定型イベント、prover の要約、運用台帳では、出力元ごとの検証で次の値を除外します。

- 生の session ID、IP、選択肢と乱数、要求本文
- capability、Cookie、秘密値・設定値、署名鍵
- S3 bucket、完全な key / URI、署名付き URL、非公開のローカルパス
- アカウント ID、ARN、ダイジェスト付きイメージ URI
- 生の例外、AWS `Cause`、CloudWatch の state reason、サービス側の終了理由

共通 sanitizer は、既知の秘密フィールドと値の形式を拒否し、深さとバイト数を制限します。sanitizer が判定できるのは既知の形式だけなので、出力元は、外部エラーを定義済みの理由・分類へ変換してから渡します。AWS 管理ログや実行履歴に残る資源識別子は、アクセスを制限した運用証拠として扱い、定型イベントと台帳には写しません。

## ブラウザの検証観測

投票時の選択肢と乱数を使う確認の一部は、ブラウザ内で行います。ブラウザは判定後に Cast の結果を送り、サーバーはそれと自分のチェックから判定を組み立てて記録します。ブラウザだけが行う投票記録の比較は、この記録に含まれません。そのため、記録された判定は、画面の最終判定と異なることがあります。送る条件と内容は[検証の実行フロー](../verification/design-and-flow.md#判定後に記録する観測)、要求と応答は[観測 API](../api/endpoints.md#post-apisessionssessionidfinalizationsfinalizationidverificationobservations)に示します。

サーバーは、現在の集計との一致、終了済みの検証結果、保存済みシナリオ、サーバー側チェック、STH の実行時条件を確認し直してから記録します。記録後、総合状態とは独立に必須チェックを数え直し、`verification_run_summary` の出力を試みます。出力に失敗しても、記録した観測はそのまま残ります。数えるのは、必須チェックの定義のうち、成功した結果がちょうど一つではないものです。結果の欠落と重複も数に入ります。この観測は記録用で、画面の表示と検証の実行には影響しません。

## 監視の定義・構成・実測・配送

監視の確認結果は、ソースの定義から宛先への配送まで、次の四つの段階に分けて記録します。

| 状態       | 確認したこと                                                     |
| ---------- | ---------------------------------------------------------------- |
| Defined    | コード・Terraform に形式、filter、alarm、subscription がある     |
| Configured | 対象の AWS 環境に構成された                                      |
| Matched    | 実際の適切なイベントが filter に一致し、想定した metric を作った |
| Delivered  | 意図した宛先まで通知が届いた                                     |

アラームの `OK` は、設定した評価条件が成立していないという意味です。3 回中 3 回の超過で通知するアラームは、1 回や 2 回の超過では `OK` のままです。利用の少ないデモでは、操作がないために `OK` が続くこともあります。ダッシュボード、適用後の Smoke、入口の確認、投票から検証までの実行、受入イベントは、それぞれ別の事実を確かめます。

## メトリクスと検出レイヤ

### AWS の標準メトリクス

Terraform が定義するアラームは、環境ごとに五つです。検証判定の矛盾を直接通知する一つと、キューの異常が続いたときに運用通知へ送る四つです。

| アラーム         |  数 | 条件                      | 評価          |
| ---------------- | --: | ------------------------- | ------------- |
| 検証判定の矛盾   |   1 | 矛盾の件数 `> 0`          | 1分           |
| 二つの DLQ       |   2 | depth `> 0`               | 5分 × 3回連続 |
| 二つの作業キュー |   2 | 最古メッセージ `> 900` 秒 | 5分 × 3回連続 |

データがない期間は `notBreaching` として扱うため、利用のない時間は正常と数えます。

Lambda の失敗と実行制限、DynamoDB の読み書き制限、状態機械の失敗と時間切れ、API の 5xx、定期整合処理の配送失敗、GPU の容量は、アラームを置かず、AWS の標準メトリクスとダッシュボードで調べます。署名の拒否、容量待ちの時間切れ、プローバーの失敗は、writer への通知が成功すれば、結果を保存して実行が成功で終わります。これらは状態機械の失敗のメトリクスではなく、集計の終了結果のメトリクスに現れます。

配備の進行と最終結果は、CodePipeline の実行単位で確認します。受入イベントは、Smoke のビルドが検査を終えた後に、そのビルドの中で送ります。送信に失敗すると、Smoke は失敗します。

### ログの定義済みフィールドによるメトリクス

アプリの判断は、ログの定義済みフィールドから測定値へ変換します。

| イベント・条件                                    | 数えるもの                   | dimension                   |
| ------------------------------------------------- | ---------------------------- | --------------------------- |
| `dispatch_dropped`                                | このイベントの数             | 定義済み `reason`           |
| 終了時の `finalize_state_transition`              | 集計の終了結果               | 定義済み `reason`           |
| `finalization_admitted`                           | 新規集計の受付               | なし                        |
| `verification_run_summary`                        | 検証結果の失敗分類           | 定義済み `failure_category` |
| `fully_verified` かつ `failed_required_count > 0` | 必須チェックと総合状態の矛盾 | なし                        |

`dispatch_dropped` は、再配送される不正なメッセージも受信のたびに数えるため、破棄が確定したメッセージの数より多くなる場合があります。

dimension に使うのは、表の定義済みの値だけです。session、finalization、request、IP、保存キーを使わないことで、秘密を守り、custom metric の種類が利用数に応じて増えることも防ぎます。

### ダッシュボード

ダッシュボードは直近24時間の API 要求・5xx・p99 遅延、Lambda の errors / throttles、キューの経過時間・DLQ、集計の破棄・終了、検証失敗分類、通常は0である判定矛盾を並べます。さらに、28日分の API 成功率と集計受付・終了の件数を表示します。

割合には必ず標本数を添え、一回成功した100%と、多くの要求が成功した100%を見分けられるようにします。p99 は調査用の表示です。遅延に対するアラームは未定義です。

### API 成功率と非同期集計の完了率

28日間の API 指標は API Gateway `Count` を全件、`Count - 5XXError` を good、`5XXError` を bad とします。認証、capability、origin、レート制限、入力不正などの想定内4xxも、non-5xx として good に含みます。この指標が表すのは API の応答の成否で、投票の完了とは別の指標です。`Count = 0` の期間は `insufficient_evidence` とします。dimension は `ApiName` / `Stage`、`Count` は `SampleCount`、`4XXError` と `5XXError` は `Sum` で集計します。

非同期集計の完了率は、保存成功後の `finalization_admitted` を起点に、`finalization_id` ごとに集計します。終了時刻には最も早い終了遷移の時刻を使い、結果の分類には、その ID の終了遷移すべてを使います。完了期限は受付から40分です。ログの到着の遅れに備えて、集計はその後5分待ってから行います（完了期限は40分のままです）。

| 結果                                                                                                    | 分類                                |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 40分以内の `succeeded`                                                                                  | good                                |
| 40分以内に `FINALIZATION_RESULT_INVALID`、`USER_CANCELLED`、`INVALID_FINALIZATION_ARTIFACT` で `failed` | 想定内の終了として分けたうえで good |
| 基盤障害・timeout、40分を超えた終了、期限までの終了がない評価対象                                       | bad                                 |
| 期限と配送猶予がまだ終わらない作業                                                                      | `inside_window`                     |
| 評価対象が0件                                                                                           | `insufficient_evidence`             |

この「good」が表すのは、基盤が処理を期限内に終えたことです。利用者の取消や、不正な成果物の拒否も含みます。想定内の理由は `packages/diagnostics/src/canonicalEvents.ts` が定義し、期限の判定と集計は CloudWatch Logs Insights のクエリが行います。

これらは調整中の測定値で、用途は観測です。burn-rate アラームと error budget によるデプロイ制限は未設定で、Apply、rollback、復旧、キュー再投入の判断は、測定結果とは別の手続きで行います。

### 通知の境界

検証の矛盾を知らせる専用アラームは、次の組み合わせだけを検出します。

```text
outcome == fully_verified
AND independently_counted_failed_required_checks > 0
```

この通知が示すのは、「必須チェックが満たされないのに完全検証と記録された」という判定処理自体の矛盾の疑いです。用途は証拠の保全と調査で、画面の判定はそのまま保持します。

別の `ops-actionable` SNS topic には、上記の持続条件を持つ四つのアラームと、管理対象 CodePipeline の正確な `FAILED` イベントだけを送ります。アラームは EventBridge が対象名と `ALARM` 状態を確認して中継し、パイプライン失敗は別のイベント経路として扱います。

通知本文に含めるのは、定義済みの環境、資源またはパイプライン、時刻、状態、dashboard、runbook ID と、パイプライン通知だけに必要な制限済み execution ID です。通知は調査のきっかけで、Apply、rollback、復旧、再投入、削除、設定変更は、人が別の手続きで行います。

二つの通知経路のメール購読は、独立した任意設定です。それぞれ専用の SSM `SecureString` が定義どおり存在するときだけ構成し、topic と policy は経路ごとに分けます。宛先の値は SSM から読みます。復号した値は、暗号化してアクセスを制限した Terraform state と保存済み計画に含まれ、tfvars、Terraform output、ログ、公開文書には出しません。経路ごとに別の宛先を設定する運用とします（宛先が同じかどうかは、Terraform の検査の対象外です）。構成、受信者の確認、テスト通知の配送は、経路ごとに確認します。

## 運用台帳の記録形式

障害とデプロイの前後関係を長い期間で見るため、運用台帳へ三種類のイベントを記録します。EventBridge が必要項目の候補を取り出し、normalizer がイベントごとの正確なキー集合と値を再検証してから保存します。

共通項目は `ts`、`event_type`、`env`、`resource_name`、`state` です。追加する項目は次に限ります。

| `event_type`                 | 追加項目                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `alarm_state_changed`        | なし                                                                            |
| `pipeline_execution_changed` | `pipeline_execution_id`                                                         |
| `deployment_accepted`        | `deployment_id`、`pipeline_execution_id`、`deployment_mode`、`plan_disposition` |

`pipeline_execution_id` は管理対象のパイプラインと対応する受入イベントの小文字 UUID、`deployment_mode` は `normal` / `rollback`、`plan_disposition` は `changed` / `empty` だけです。キーの欠落、追加、別名は拒否します。

台帳に残すのは、上の項目だけです。たとえば、ソースの正確な SHA を調べる場合は、台帳の `pipeline_execution_id` で CodePipeline の実行を特定し、ソースのリビジョンを確認します。

EventBridge の配送は重複することがあるため、台帳には同じイベントが複数回入る場合があります。変更後の状態を見る query は、`pipeline_execution_id` と定義済みの状態で重複を除きます。表示するのは、受入数、開始から受入までの時間、パイプラインの終了、失敗した実行とその後の受入の並び、再開・置換・再試行の手間で、いずれも project 単位の代理指標です。

## 保持期間

長期の前後関係を見る台帳と、詳しい診断ログでは寿命を分けます。開発環境と本番環境の保持期間は、Terraform で次のように管理します。

| ログ                                                          | develop | 本番（main） |
| ------------------------------------------------------------- | ------- | ------------ |
| capacity provider、Step Functions、七つの Lambda、API Gateway | 90日    | 180日        |
| operations ledger                                             | 365日   | 731日        |
| App の CodeBuild                                              | 180日   | 365日        |

runtime のログ名は Terraform が管理する物理名とコンポーネントの接尾辞に合わせ、image-signature-verifier だけは `stark-ballot-sim-` を名前接頭辞に使います。CodeBuild のログは Bootstrap が管理します。

CloudTrail と CloudFront のアクセスログは、App / Foundation / Bootstrap の構成の対象外です。CloudTrail は、アカウントや組織の側で管理される場合があります。

セッション、票、非公開証拠の TTL とライフサイクルは、監視の都合とは独立に決めています。定期的に実証明を実行する監視（CloudWatch Synthetics）は構成していないため、利用者の一連の操作の確認には、Smoke と実際の操作の記録を使います。

<!-- source: packages/diagnostics/src/canonicalEvents.ts, packages/diagnostics/src/logger.ts, packages/diagnostics/src/safeLogPayload.ts, apps/api/src/server/http/requestLogging.ts, apps/api/src/server/api/handlers/verificationObservation.ts, apps/api/src/server/api/handlers/verificationObservability.ts, apps/web/src/routes/verify/hooks/useVerificationObservation.ts, scripts/aws/lib/finalization-sli.ts, scripts/aws/observability-query-pack.ts, infra/lambdas, infra/docker/entrypoint.sh, infra/terraform/app/monitoring.tf, infra/terraform/app/observability_detection.tf, infra/terraform/app/finalization_sweep.tf, infra/terraform/app/ops_ledger.tf, infra/terraform/app/runtime_logs.tf, infra/terraform/app/storage_retention.tf, infra/terraform/bootstrap/app-pipeline-scripts/delivery.sh, infra/terraform/bootstrap/storage_retention.tf -->
