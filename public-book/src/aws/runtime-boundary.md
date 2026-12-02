# 実行環境とリクエスト境界

入口から API までの経路、経路ごとの認証、実行プロファイル、API Gateway の入力検査を示します。

本番環境（main）のページ表示と投票は、同じ公開ホスト名から Cloudflare を経由して CloudFront に接続します。CloudFront は静的ファイルを S3 から配信し、`/api/*` の要求を API Gateway へ転送します。S3 のバケットは非公開で、利用者への配信は CloudFront の OAC（Origin Access Control）を通します。保存先のバケットと内部のワーカーは、サーバーが決めます。

```mermaid
flowchart TB
  B["ブラウザ"] --> F["Cloudflare"]
  F -->|本番の入口認証| C["CloudFront"]
  C -->|ページ・静的ファイル| S["非公開S3"]
  C -->|/api/*| G["API Gateway"]
  G --> A["public-api Lambda"]
```

拡張子のない画面URLは `index.html` へ解決し、その後の画面遷移を React Router が処理します。API Gateway の先では、Hono がルート定義に従ってハンドラーを呼び出します。外部向けのパスと応答形式は `packages/api-contract/src/routes/inventory.ts` が定義し、`apps/api/src/server/api/routes/definitions.ts` が実行環境へ接続します。

## 接続経路の認証とセッション権限

本番の経路には二つの認証があります。CloudFront は、ページ・静的ファイル・API のいずれでも、公開ホスト名と Cloudflare が付ける専用トークンを確認し、入口の迂回を拒否します。トークンはハッシュで照合し、転送前に取り除きます。さらに、CloudFront は API へ専用の origin-verification header を付け、API の各ハンドラーはその値が欠落・不一致なら拒否します。API Gateway の URL を直接呼んだ要求も、この確認の対象です。CORS の preflight と、API Gateway の本文検査による `400` は、この確認より前に応答します。

利用者の IP も、この認証済み経路を前提に扱います。CloudFront は単一の `CF-Connecting-IP` があり、形式条件を満たすことを確認します。API は `TRUSTED_PROXY=cloudflare` でその値を有効な IPv4 / IPv6 アドレスとして検証します。利用者の IP として使うのは、この値だけです。値が欠落・不正な場合、IP を必要とするルートは要求を拒否します。

main では、セッション作成、投票、集計開始の三つの要求で、サーバーが Turnstile を検証します。token がない場合、検証に失敗した場合、用途やホスト名が一致しない場合は、要求を拒否します。

開発環境（develop）は Cloudflare を経由せず、CloudFront の署名付き Cookie で運用者向けに入口を制限します。対象はページ、静的ファイル、`/api`、`/api/*` です。CloudFront へ登録するのは公開鍵だけで、署名用の秘密鍵は KMS 内に残ります。この Cookie による制限は develop だけのもので、制限を通った要求では Turnstile を省略します。

どちらの環境でも、特定のセッションを操作する権限は、入口の認証とは別に確かめます。セッションに属する API は、URL の `sessionId` と `X-Session-Capability` を照合します。各ルートでは、必要な capability、Turnstile、レート制限、入力検証を定められた順序で適用します。

証拠のダウンロードにも同じセッション権限が必要です。ブラウザと CLI は、capability で保護された API から取得します。配布の条件は[公開境界](../verification/public-boundary.md)に定義しています。

## 実行プロファイル

ローカルの画面確認には、本物の証明生成を待たずに使える模擬証拠があります。模擬証拠と AWS の証明が混ざらないよう、保存方式と証明方式は、実行プロファイルを一つ選んでまとめて決めます。

サーバーは `RUNTIME_PROFILE`、ブラウザのビルドは `VITE_RUNTIME_PROFILE` を使います。サーバーはアダプターを作る前に選択を解決し、保存先、証明方式、集計方式、証拠配信、レート制限、Turnstile の設定を一組として検証・固定します。

| プロファイル                | 保存先   | 証明の種類         | 集計・証拠保存                                             |
| --------------------------- | -------- | ------------------ | ---------------------------------------------------------- |
| `local-demo`                | メモリ   | 模擬証拠           | 同期・ローカル。ブラウザの模擬APIで画面を試す              |
| `static-mock-e2e`           | ファイル | 模擬証拠           | 同期・ローカル。静的ビルドと Hono で E2E を行う            |
| `local-proof-development`   | メモリ   | 開発用の偽レシート | 同期・ローカル。Rust host との接続を確かめる               |
| `local-proof-production`    | メモリ   | 本物の STARK 証明  | 同期・ローカル                                             |
| `target-aws-async`          | DynamoDB | 本物の STARK 証明  | 非同期・S3                                                 |
| `target-aws-async-quiesced` | DynamoDB | 本物の STARK 証明  | 非同期・S3。develop の復旧時に新規公開セッションを拒否する |

AWS 用プロファイルは DynamoDB、S3、非同期処理、DynamoDB のレート制限、Turnstile の迂回禁止をまとめて選び、証明は本物の STARK 証明に固定します。休止用の `target-aws-async-quiesced` は、サーバー専用のプロファイルです。復旧時のキュー消費と定期整合処理の停止は、[停止して復旧先を切り替える手順](terraform.md#dynamodb-復旧先の切替)で明示的に制御します。

AWS のデプロイ先は `RUNTIME_DEPLOYMENT_ENV=develop|main` で指定し、アカウント、リージョン、テーブル、キューなどの識別子を別途検証します。秘密値は、プロファイルに渡した参照先のうち、用途ごとに許可されたパスだけから解決します。参照を解決する処理も、最初に確定したアカウント・リージョン・環境に固定されます。

## REST Gateway の入力境界

API Gateway は Regional の REST API で、`live` ステージを使います。CloudFront がステージを origin path に加えるため、公開 URL は `/api` のままです。

投票、集計の作成とキャンセル、検証の開始と観測の POST は、共有のリクエストスキーマから生成したモデルで、Lambda より先に本文を検査します。セッション作成は、本文の省略を認めます。この検査は capability の認証より前に行うため、本文と認証の両方が不正な要求には、`400` が先に返る場合があります。Hono は、そのあとで認証、本文の上限、意味の検証を行います。

アクセスログが記録するのは、`requestId`、`requestTime`、`method`、`pathTemplate`、`status`、`protocol`、`responseLength`、`responseLatency`、`integration`、`responseType` の 10 項目です。`requestId` には、利用者が上書きできない `extendedRequestId` を使います。実行ログとデータトレースは無効です。ログ出力に使うアカウント共通の CloudWatch ロールは、App の管理対象外です。

API Gateway が JSON の本文をテキストとして検査できるよう、binary media type は指定しません。応答には Lambda のレスポンスストリーミングを使い、Hono の応答を元のバイト列のまま送ります。そのため、ZIP の配信は Accept の順序に依存しません。成果物の読み出し上限は API が適用し、API のキャッシュは無効です。

<!-- source: packages/runtime-config/src/env/runtimeProfile.ts, packages/runtime-config/src/env/public-runtime-config.ts, packages/api-contract/src/routes/inventory.ts, apps/api/src/server/api/routes/definitions.ts, apps/api/src/server/api/security/turnstile.ts, infra/terraform/app/frontend_static.tf, infra/terraform/app/frontend-viewer-request.test.ts, infra/terraform/app/target_lambdas.tf -->
