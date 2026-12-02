# AWS 実行基盤

この部は、公開デモと開発環境を動かす AWS の構成を説明します。API は集計要求を保存して受付結果を返し、GPU 関数が STARK 証明を生成します。ブラウザは集計の状態をあとから取得し、生成された証拠を使って検証へ進みます。

ページ配信と投票受付には短い応答が必要です。一方、この配備の証明生成は、GPU と専用の実行環境を使う長い計算です。証明の待ち時間や再試行が利用者への応答に影響しないよう、処理を分けています。

```mermaid
flowchart TB
  B["ブラウザ"] -->|集計要求| A["API：受付を保存"]
  A -->|作業を登録| Q["キュー"]
  Q --> P["Step Functions から GPU 関数を呼び出す"]
  P --> R["結果と証拠を保存"]
  B -->|集計状態を取得| R
```

非同期処理では、重複配送、待機中の取消、証明生成後の結果保存失敗が起こり得ます。非同期プローバーは、作業の識別子と保存済みの状態を照合し、古い作業が現在の結果を書き換えないようにします。

配備ごとにプローバーをビルドしてダイジェストを固定し、GPU 関数の呼び出し前に署名を検証します。環境ごとのパイプラインが同じ実行で保存した Terraform 計画を適用し、静的サイトを公開して Smoke を実行します。本番では適用前に計画を一度承認します。

本番環境の `stark-prod/main` は、Cloudflare と CloudFront を経由して公開デモを提供します。開発環境の `stark-dev/develop` は、運用者向けの署名付き Cookie で入口を制限します。

次の構成図は、通常稼働時の入口、証明生成、検証と保存先をまとめたものです。本番と開発は別々の資源を持ち、図の入口部分に環境ごとの違いを示しています。図を選ぶと拡大して確認できます。

[![AWS実行構成図。本番はCloudflare、開発は署名付きCookieで制限したCloudFrontを入口とし、APIから証明生成と検証の非同期経路へ進む。](images/aws-architecture-overview.png)](images/aws-architecture-overview.png)

この部の各ページは、次の内容を定義します。

- [実行環境とリクエスト境界](runtime-boundary.md): 入口の経路、認証、実行プロファイル、API Gateway の入力検査。
- [AWS サービスの役割分担](design-and-services.md): どのサービスが何を担当するか。
- [データ配置と保存先](topology.md): DynamoDB と S3 の保存内容、プローバーのネットワーク配置。
- [非同期プローバー](async-prover.md): 集計要求の受付から結果保存までの流れ、期限、再試行。
- [検証ワーカー](verification-worker.md): レシート検証の流れ、完了条件、再試行。
- [コンテナイメージの署名検証](image-signing.md): プローバーのコンテナの署名を確かめる手順。
- [Terraform とデプロイ管理](terraform.md): 管理単位、パイプライン、承認、復旧先の切替。
- [監視と障害調査](observability.md): ログ、メトリクス、アラーム、運用台帳、保持期間。

証明生成後の「Verified」の表示可否は、[Verified の表示条件](../verification/gating-logic.md)が決めます。

<!-- source: packages/runtime-config/src/env/runtimeProfile.ts, packages/deployment-authority/deployment-targets.json, packages/application/src/finalize/usecases/finalize-async.ts, infra/terraform/app/step_functions.tf -->
