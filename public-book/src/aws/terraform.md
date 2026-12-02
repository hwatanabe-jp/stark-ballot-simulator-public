# Terraform とデプロイ管理

AWS Organizations の管理アカウントは組織の統制、IAM Identity Center、請求を担当します。開発と本番のメンバーアカウントが、それぞれの Terraform state、パイプライン、配備用の成果物とアプリケーションの実行資源を持ちます。

Terraform の管理単位は、Bootstrap、Foundation、App の三つです。この分担により、API を修正するたびに、証明生成用のネットワークやコンテナのビルド環境を作り直す必要がなくなります。各環境で、管理者は Bootstrap と Foundation の保存済み計画をローカルで確認して適用します。Bootstrap はバックエンド、鍵、配備用の権限とパイプラインを管理します。Foundation はネットワーク、秘密でない設定値の初期化、署名プロファイル、Prover とビルドキャッシュ用の ECR を管理します。App は稼働するアプリケーションの資源を管理し、環境ごとのパイプラインが適用します。秘密値は、管理者が SSM の `SecureString` として作成し、保護された経路で管理します。

[![デプロイ構成。管理者による基盤の適用、イメージのビルド、保存計画の適用、静的配信と検証。](images/aws-deployment-control.png)](images/aws-deployment-control.png)

## 保存済み計画と承認

運用者が完全なコミット SHA を指定して開始します。ソースを確認した x86_64 ビルドは CUDA の中間段階をキャッシュから再利用し、ImageID の照合、コンテナの動作確認、スキャン、署名を行います。Plan は同じ実行で得たダイジェスト付き URI と署名を確認し、Lambda ZIP の版とハッシュを固定して計画を保存します。本番ではこの計画に一度承認が必要です。開発環境では自動で先へ進みます。

Apply は保存した計画を state lock の下で適用します。秘密の origin header を含むため、計画の全文は暗号化し、閲覧を制限します。静的配信はオブジェクトを照合してキャッシュの無効化を待ちます。Smoke は公開中の関数、適用されたスケーリング、状態機械、署名検証器を照合します。

## 開発環境の実証明

通常の develop では Smoke が専用プロジェクトの権限で、現在の発行鍵に KMS 署名を要求します。CloudFront 公開鍵と照合し、対象ホスト限定で有効期間が一時間の Cookie を直前に生成して検査用プロセスへ渡します。秘密鍵は KMS 内に留まり、Cookie はログや成果物に保存しません。S0 について本番モードの証明を一件生成し、元のレシートを検証して seal の改ざんを拒否するところまで確認します。休止時は受付停止、コンシューマー無効化、GPU の残数ゼロを確認します。

## DynamoDB 復旧先の切替

PITR と元テーブルを保ち、停止期間を設けて別名の sessions / votes テーブルへ復元します。復元先の二表の対応、スキーマ、索引、KMS、TTL、PITR、削除保護、IAM を検証してから、具体的な参照先の設定変更を新しい実行の保存済み計画で配備し、Smoke で検査します。

develop の `application_quiesced` は、ソースとしてレビューする保守設定です。止めるのは、新規セッション、キュー消費、集計状態の定期整合処理です。既存セッションへの書込みと実行中のジョブは動き続けるため、運用者が入口を閉じ、すべての書込み元の停止と処理の完了を確認します。再開も、設定変更をレビューし、新しいパイプライン実行で適用します。旧表へ戻す場合、切替後に新表へ書いた内容は旧表にはありません。データ検証、RTO / RPO、停止許容時間、再開、後日の削除には、個別の許可と証跡が必要です。復旧できることは、これらの手続きと実際の演習で確認します。

## 差分と保持

差分調査は、配備済みのコミット、入力、バックエンド、provider lock を用いたローカルの `terraform plan -detailed-exitcode` で行い、終了コードで差分の有無を判定します。各 root の state と鍵の識別子は維持し、S3 のロックを使います。同じコミットでも再実行でき、部分的な適用の後は新しい実行で再計画します。Prover リポジトリは新しいイメージを二十件保持します。使用中のダイジェストが失効した場合も、通常のビルド、スキャン、署名、配備で復旧します。

<!-- source: infra/terraform/bootstrap, infra/terraform/foundation, infra/terraform/app, infra/terraform/bootstrap/app-pipeline-scripts/delivery.sh, scripts/aws/README.md, packages/deployment-authority/deployment-targets.json -->
