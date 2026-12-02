# コンテナイメージの署名検証

AWS では、プローバーコンテナの採用前と GPU 関数の呼び出し前に署名を検証します。承認された内容のダイジェストを選び、期待する署名者による署名であることを確認します。

計算後に行う STARK レシートの検証は、ゲストプログラムの実行を確認するもので、コンテナの起動より後に行われます。そのため、起動するコンテナの確認は、事前の署名検証が担います。

## Image ID との関係

コンテナイメージと zkVM ゲストの Image ID は、識別する対象と確認方法が異なります。

| 識別対象     | 確認方法                                                       | 確認する内容                                             |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------- |
| コンテナ全体 | ECR の内容ダイジェストと、Notation / AWS Signer による署名検証 | 選択・起動対象のコンテナを期待する署名者で検証できること |
| zkVM ゲスト  | 期待する Image ID を指定した STARK レシート検証                | 期待するゲストが計算を行ったこと                         |

```mermaid
flowchart TB
  C["コンテナの署名を確認"] --> B["GPU 関数の同期呼び出し"]
  B --> P["プローバーを起動し、開始条件を確認"]
  P --> R["STARKレシート"]
  I["期待するImage ID"] --> V["レシートを検証"]
  R --> V
```

コンテナの署名検証、ゲストの同一性、投票結果の総合判定は、それぞれ確認対象が異なります。ゲストの同一性は[期待する Image ID](../zkvm/image-id.md)に対する STARK レシート検証で、得票表示や投票の包含は他の必須チェックで確認します。

この署名方式は AWS Signer のプロファイル、ECR の署名設定、検証ツールと信頼ルート、デプロイ権限の分離を信頼します。確認できるのは、期待する署名者が署名したコンテナであることまでです。署名の事前確認と採用の記録は運用側の記録で、公開 ZIP の対象外です。

## ダイジェスト固定

アプリが使う `prover_image_uri` は、`@sha256:<64-hex>` で終わる URI に限定します。実行用のリポジトリはタグを上書きできない設定（`IMMUTABLE`）で、ビルドごとに新しいタグを使います。事前確認と実行時確認は、タグではなく、常にこの内容ダイジェストを対象にします。

配備ごとに x86_64 イメージをビルドし、登録したダイジェストのスキャン完了と HIGH / CRITICAL が 0 件であることを確認します。ECR による署名が指定のプロファイルで完了したら、そのダイジェストを含む URI を Plan に渡します。CUDA のビルドキャッシュは別のリポジトリに保存します。

## App 配備前とプローバー起動前の検証

Plan では、チェックサムで固定した Notation、AWS Signer plugin、ECR credential helper、信頼ルートを CodeBuild で使い、選択した digest を native CLI で検証します。同じ assets を runtime Lambda の ZIP にまとめ、その ZIP の S3 VersionId と SHA-256 を保存済み計画に含めます。拒否、失効、timeout、不一致のいずれかがあれば、配備は止まります。

本番では App 計画を一度承認します。Apply が verifier のコード・設定と変更不能バージョンを配備します。Step Functions はその qualified ARN を直接呼び、GPU 関数の呼び出し前に署名を再検証します。

容量待ちでは実行前の throttle だけを再試行します。コンテナ起動時には、入力を取得する前に現在の集計を開始してよいか確認します。この[開始条件の確認](async-prover.md#容量待ちと関数の開始条件)が見るのは集計の状態です。署名の検証は、Step Functions の最初の段階が行います。

### 署名検証の手順

verifier は次の六段階を実行します。

1. アカウント、リージョン、リポジトリ、ダイジェスト、URI、署名プロファイルの整合を確認する。
2. `DescribeImageSigningStatus` を時間と回数を制限して呼び、期待するプロファイルが一意で `COMPLETE` であることを確認する。
3. 同梱ファイルの許可一覧、種類、サイズ、モード、チェックサムを確認し、期待する資産マニフェストと信頼ルートに照合する。
4. 対象リポジトリと署名プロファイルに限った strict trust policy を一時作業領域に作る。
5. `notation verify <digest-pinned-image-uri>` を、実行時間を制限して呼び出す。
6. 成功時は `result = VERIFIED`、`mode = cryptographic`、verifier version、trust-policy hash を返す。失敗は定義済みの理由コードへ絞って返す。

Step Functions が GPU 関数を呼ぶのは `VERIFIED` と `cryptographic` の両方があるときだけです。verifier の呼び出しが一時的に失敗した場合は、最大 3 回再試行します（2 秒から始め、間隔を 2 倍にします）。署名の準備不足、資産やポリシーの不一致、Notation の失敗、時間切れ、再試行を使い切った呼び出し失敗では、GPU 関数を呼ばずに失敗を記録します。

### 配備済み検証器の照合

Apply と Smoke は、配備された Lambda の変更不能バージョンを取得し、そのコードハッシュと設定を計画時の情報に照合します。実行ロールの信頼ポリシー・権限・permissions boundary と、Step Functions がそのバージョンを呼ぶことも確認します。

必要な情報が欠落した場合や不一致があれば、その実行は失敗します。原因を解消し、[新しい計画で配備](terraform.md#保存済み計画と承認)します。

<!-- source: infra/image-signature-verifier, infra/lambdas/image-signature-verifier, infra/terraform/app/step_functions.tf, infra/terraform/foundation/ecr.tf, infra/terraform/bootstrap/app-pipeline-scripts/build-prover-image.ts -->
