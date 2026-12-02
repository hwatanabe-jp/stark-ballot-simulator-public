# 非同期プローバー

集計要求の受付から結果の保存までの、非同期の流れを示します。受付から計算開始までには待ち時間があり、その間にキューの再配送による重複要求や利用者の取消が起こり得ます。そのため、プローバーは、保存済みの集計状態を確認してから計算を開始します。

## 集計要求の受付

`POST /api/sessions/:sessionId/finalizations` は、URL のセッションと capability を照合し、Turnstile（[環境ごとの条件](../api/endpoints.md#ボディサイズturnstileレート制限)）、レート制限、集計開始の前提条件を確認します。AWS の非同期経路では、次の順で作業を登録します。

1. zkVM 入力を構築し、集計状態を `pending` として保存する。
2. 非公開 S3 の `sessions/{sessionId}/{finalizationId}/input.json` に入力を保存する。
3. 正しい S3 キーを含む作業メッセージを SQS へ送る。
4. `202 Accepted` と、`pending` の `FinalizationResource` を返す。

`queuedAtMs` は試行の ID とともに、状態や入力の保存、SQS への送信より前に決まります。既存の試行が先に成立していれば、新しい作業は登録せず、その試行の状態を返します。

クライアントは、`GET /api/sessions/:sessionId/finalizations/current` を capability 付きで呼び出して状態を取得します。

## キューメッセージの検証と実行開始

`proof-dispatcher` は SQS メッセージを一件ずつ読みます。まず、メッセージの形、`recordType`、セッションと集計の識別子を検証し、入力、出力先、バンドルの S3 キーが同じ集計の正規の配置であることを確認します。必要な AWS 設定が欠けている場合も、開始を拒否します。

次に、現在の集計レコードを読みます。該当するレコードがない場合や、メッセージの `finalizationId` が現在の `pending` と一致しない場合は、古い作業として破棄します。取消後に再配送された要求が、新しい計算を始めるのを防ぐためです。一方、壊れたメッセージ、キーの不整合、一時的な AWS 呼び出し失敗は再試行し、解消しなければ DLQ へ移します。

条件を満たすと、API が保存した入力のキーを渡して、`StartExecution` で Step Functions を開始します。この時点では計算資源の空きが分からないため、状態は `pending` のままです。

develop の[保守設定](terraform.md#dynamodb-復旧先の切替)では新規セッションを拒否し、両方の SQS コンシューマーと定期整合処理を停止します。GPU の実行環境は最小・最大ともに 0 です。

## Step Functions

最初の `VerifyImageSignature` は署名検証関数の固定バージョンを呼びます。選択したイメージの署名が正しく、応答が `VERIFIED` かつ `cryptographic` の場合だけ、証明生成に進みます。

### 容量待ちと関数の開始条件

`RunProver` は GPU 関数の `$LATEST.PUBLISHED` を同期呼び出しします。署名を検証した digest、集計・セッションの識別子、受付時刻、実行 ARN、S3 入力キーと出力接頭辞が呼び出しに含まれます。更新中に公開版が切り替わっても、関数は自分の digest と一致する場合だけ開始条件の確認へ進みます。

再試行するのは、Lambda が実行前に返す `TooManyRequestsException` だけです。30 秒ごとに最大 60 回再試行し、使い切ると `PROVER_CAPACITY_WAIT_TIMEOUT` で失敗します。関数エラー、無効化された関数の呼び出し、実行されたか不明なサービス障害は、再試行の対象外です。開始時には、writer が現在の集計を確認して `running` と `startedAtMs` を保存します。関数が入力を取得するのは、この開始許可を得た後です。

関数は成功時に JSON の `null` を返します。Step Functions が元の入力を保持して writer を呼び、成果物から結果を復元します。障害は時間切れとタスク失敗に分けて通知します。

### 期限と再試行

| 項目            | 値                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| ホストの期限    | 120 秒。期限後に終了を要求し、10 秒たっても終了しない場合は強制終了する                                      |
| GPU 関数の期限  | 実行開始から 300 秒                                                                                          |
| Step Functions  | 同期呼び出しの期限は試行ごとに 330 秒。容量待ちの再試行は 30 秒間隔で最大 60 回（待機の合計は最大 1,800 秒） |
| S3 アップロード | オブジェクトごとに最大 3 回（待機は 2 秒、4 秒）。失敗マーカーは別に最大 3 回（待機は 1 秒）                 |

## コンテナ内の証明生成

プローバーは [T4 搭載の GPU 関数](design-and-services.md#gpu-関数による証明生成)です。バケットと許可された writer は関数設定が供給し、adapter は各要求専用の作業ディレクトリを作ります。

コンテナの entrypoint は、開始許可を得てから S3 の入力を取得し、必須フィールドを確認して zkVM ホストを実行します。続いて、Rust の `prover-artifacts` が公開ファイルを作って検査し、shell が次の五つを ZIP にして、関連ファイルとともに非公開の S3 へアップロードします。作り方と検査の内容は[バンドル構造](../verification/bundle-structure.md#同期バンドルと非同期バンドルの違い)に示します。

```text
receipt.json
journal.json
public-input.json
election-manifest.json
close-statement.json
```

AWS 用プロファイルとこのコンテナが受け付けるのは、本物の STARK 証明だけです。

## 公開用ファイルと内部ファイル

ZIP に収めるのは、上記の五つのファイルです。`input.json` などの[保護対象](../verification/public-boundary.md)は、ZIP の外に保存します。

ビットマップは、ホストがルートの一致を確認できた場合に、ZIP の外の同じ集計用接頭辞へ保存します。ビットマップが利用可能になるのは、writer が内容を検証し、集計結果と一緒に保存した時点です。`verification.json` は、後続の[検証作業](verification-worker.md)が保存します。

### failure-marker.json の形式と利用条件

開始許可を得たコンテナが非ゼロ終了した場合、entrypoint は `failure-marker.json` の保存を試みます。これは、画面へ生のエラーを出さずに、障害の種類を writer へ伝えるための非公開ファイルです。開始許可の前に終了した場合と、署名の検証で止まった場合は、マーカーを作りません。

内容は `category` だけで、値は `configuration`、`input`、`prover_execution`、`infrastructure_interruption`、`artifact`、`upload`、`timeout`、`unknown` のいずれかです。

保存は、同じ集計の S3 接頭辞への新規作成だけを許可します。writer は、形と値を検証できたときだけ障害詳細へ取り込み、それ以外は一般的なタスク失敗として扱います。このファイルは配布の対象外です。

## 結果の通知・保存と定期整合処理

成功通知を受けた `finalization-writer` は、まずバンドルのキーが `sessions/{sessionId}/{finalizationId}/bundle.zip` と一致することを確認します。バンドルからレシート、ジャーナル、公開監査ファイルを復元し、存在する個別ビットマップを[ビットマップの形式](../protocol/bitmap-merkle.md)で検証します。

復元が一時的に失敗した場合は、Step Functions が回数を制限して通知を再試行します。一時的ではない復元失敗は `FINALIZATION_BUNDLE_RESTORE_FAILED` として記録し、集計を `failed` にします。

復元できた結果とビットマップの利用可否、利用可能と宣言する付随データは、一つのトランザクションで保存します。`succeeded` を公開するのは、この保存が成功した後です。保存に失敗した場合、通知が再試行されれば、保存をやり直します。

成功結果の開始時刻には、同じ集計の開始許可のときに保存した `startedAtMs` を使います。

失敗通知では署名、タスク、時間切れなどの理由を保存します。`PROVER_TASK_FAILED` の場合は、同じ集計の `failure-marker.json` を上記の条件で読み取ります。通知自体の配信失敗も Step Functions の再試行上限と失敗状態に従います。

通知が集計状態に反映されない場合に備え、EventBridge は 1 分ごとに `finalization-writer` を呼び出します。writer は未完了の集計を対応する Step Functions の実行状態と照合し、配送期限超過や結果の未記録を含む失敗・時間切れを保存します。集計を `succeeded` にするのは、成果物を復元した成功通知の処理だけです。

## 集計状態の取得

`GET /api/sessions/:sessionId/finalizations/current` は、保存済みの集計状態を読み取って返します。この GET は、保存済みの状態を読むだけです。

| 状態        | 何が起きているか                                                       |
| ----------- | ---------------------------------------------------------------------- |
| `pending`   | 受付済み。配送、実行準備、同時実行枠を待っている                       |
| `running`   | 起動したコンテナに現在の集計として開始を許可し、開始時刻を保存した     |
| `succeeded` | バンドルを復元・確認し、結果とビットマップ利用可否を原子的に保存した   |
| `failed`    | 署名、ジョブ、証拠の復元などの失敗を保存した                           |
| `timeout`   | `RunProver` の時間切れ、または開始済みの集計の実行の時間切れを保存した |

ホストの期限切れは、`failed`（`PROVER_TASK_FAILED`）として保存します。定期整合処理が実行の時間切れを検出した場合は、開始済みの集計を `timeout`、開始前の集計を `failed`（`FINALIZATION_OUTCOME_UNRECORDED`）にします。

`startedAtMs` は入力の読み出しや証明実行に先立つ開始許可の要求時刻です。画面には状態に応じて開始待ち・結果待ちを表示します。ポーリングの合間に完了した場合は結果画面へ進みます。

`succeeded` は証明生成の完了です。画面の「Verified」は、これからレシート、ジャーナル、投票と掲示板の証拠を評価して決まります。

## 証拠の取得

バンドルとレポートは capability で保護された API から取得します。4 MiB を超える `bundle.zip` は、Range を指定して分割取得します。API は、集計の識別子と S3 キーを照合し、その集計の正規の配置にあるファイルだけを返します（[取得経路](../verification/public-boundary.md#bundle-と-report-の取得経路)）。

<!-- source: packages/api-contract/src/routes/inventory.ts, packages/api-contract/src/schemas/finalizations.ts, packages/runtime-config/src/env/runtimeProfile.ts, packages/application/src/finalize/usecases/finalize-async.ts, packages/application/src/finalize/reconcile-finalization.ts, packages/aws-adapters/src/finalize/async-prover-artifacts.ts, packages/aws-adapters/src/finalize/reconcileFinalizations.ts, apps/api/src/server/api/handlers/currentFinalization.ts, infra/docker/entrypoint.sh, zkvm/host/src/artifacts.rs, infra/docker/prover-failure-marker-contract.json, infra/lambdas/proof-dispatcher, infra/lambdas/finalization-writer, infra/lambdas/ops-ledger-writer, infra/terraform/app/step_functions.tf, infra/terraform/app/finalization_sweep.tf, infra/terraform/app/prover.tf -->
