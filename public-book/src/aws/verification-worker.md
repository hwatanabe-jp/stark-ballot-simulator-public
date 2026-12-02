# 検証ワーカー

AWS では、STARK レシートの検証を、専用のキューと `verification-worker` Lambda が行います。このページは、検証の受付から結果の保存までの流れ、完了条件、再試行と終端状態を示します。検証サービスの入力とレポートの形式は[検証サービス](../zkvm/verifier-service.md)が定義します。

## 検証の受付

集計の完了通知が行うのは、結果の復元と保存までです。検証は、検証開始 API の要求で始まります。API は capability、現在の集計が成功していること、集計ごとのバンドル保存場所、期待する Image ID を確認します。そのうえで、`running` を保存してから、作業を `verification-work` に登録します。登録に失敗した場合は、保存した状態の取り消しを試みます。応答は、`verificationStatus=running`、`finalizationId`、推定所要時間、冪等な再要求かどうかを返します。再送したときの応答は[検証 API](../api/endpoints.md#post-apisessionssessionidfinalizationsfinalizationidverification)に示します。

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant A as API
  participant Q as 検証キュー
  participant W as verification-worker
  participant S as S3
  participant D as DynamoDB
  B->>A: 検証を開始
  A->>Q: 対象集計とバンドルの場所を登録
  A-->>B: running
  Q->>W: 作業を配送
  W->>D: 対象の集計結果を読む
  W->>S: bundle.zipを取得
  W->>W: Rustでレシートを検証し、ジャーナルを比較
  W->>S: bundle.zipとverification.jsonを保存
  W->>D: 検証結果と保存場所を記録
  B->>A: 検証状態を取得
  A->>D: 最新の結果を読む
  A-->>B: 検証結果
```

## ワーカーの処理と完了条件

ワーカーは、期待する Image ID が配備済みのマッピングと一致することと、作業が指す集計に成功済みの記録があることを確認します。記録のない作業は、古い作業として破棄します。続いて、S3 のバンドルを取得して[構造と公開範囲](../verification/bundle-structure.md)を検査し、`Receipt::verify(expected_image_id)` と、レシート内のジャーナルと記録のジャーナルの比較を実行します（[ジャーナルの比較](../zkvm/verifier-service.md#ジャーナルの比較)）。検証のあと、検査済みのファイルから作った公開 ZIP を同じ `bundle.zip` のキーへ保存し、レポートを `verification.json` として保存します。

検証作業の完了には、レポートの保存と、そのあとの保存場所・検証結果の記録が必要です。レポートがない場合や、アップロードに失敗した場合は、検証作業を成功として扱いません。保存に成功すると、結果は `VERIFICATION_RESULT`、バンドルとレポートの保存場所は `VERIFICATION_DELIVERY` に分けて記録します。レポートの保存に失敗した場合も、既存の `s3BundleKey` は残ります。レポートは capability 付きの API から取得するファイルで、公開 ZIP の対象外です。

ブラウザは、検証リソースを繰り返し取得して完了を知ります。この STARK の検証結果は、投票時の記録や掲示板の確認と合わせて、画面全体の判定に使います（[Verified の表示条件](../verification/gating-logic.md)）。

## 再試行と終端状態

S3 取得、バンドル検査、プロセス起動、成果物アップロード、結果の記録などの基盤処理で失敗した場合は、SQS で再試行します。3 回目の受信でも失敗すれば、終端の `failed` と内部の失敗分類の保存を試みます。この `failed` は、証明やジャーナルの不一致で CLI が返す `failed` とは別の分類です。

レポートとその所在が残るかは、失敗した段階で決まります。CLI の実行前なら、その試行のレポートはまだありません。アップロード時の失敗なら、レポートは生成済みで、配送情報は未記録です。検証結果の記録時の失敗なら、S3 のレポートと配送情報がすでに保存されている場合があります。検証作業の成否は、ファイルの有無ではなく、保存された検証結果で判断します。

<!-- source: apps/api/src/server/api/handlers/verificationRun.ts, infra/lambdas/verification-worker/, packages/aws-adapters/src/finalize/publish-verification-artifacts.ts, packages/aws-adapters/src/sqs/verificationWorkMessage.ts, packages/aws-adapters/src/sqs/publishVerificationWorkMessage.ts, infra/terraform/app -->
