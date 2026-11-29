# Image ID とゲストの識別

Image ID は、RISC Zero がゲストの ELF バイナリから導出する 256 ビットの識別子です。検証者は事前に用意した期待値を `Receipt::verify(expected_image_id)` に渡し、指定したゲストの実行結果かを検証します。

検証者は、証明を受け取る前に、受け入れる集計プログラムを決める必要があります。任意の得票数を返すゲストでも、そのゲストについて有効な証明を生成できるためです。レシートに書かれた ID をそのまま期待値にすると、プログラムの選択を差出人に任せることになります。

## RISC Zero の Image ID

```mermaid
flowchart TB
  S[レビューした集計プログラム] --> B[固定した環境でビルド]
  B --> E[ゲスト ELF]
  E --> I[Image ID を導出]
  I --> X[検証者が期待値として選択]
  R[受け取ったレシート] --> V[レシートを検証]
  X --> V
```

Image ID はゲストの実行イメージから決定的に導出されます。ELF ファイル全体を単純に SHA-256 した値でも、プローバーのコンテナイメージの digest でもありません。

ゲストのソース、依存ライブラリ、Rust コンパイラ、RISC Zero SDK、ビルド環境が変わり、生成されるゲストが変われば Image ID も変わり得ます。同じソース名や同じ `methodVersion` であることだけでは、同じバイナリの証拠になりません。

## Image ID の導出

ホストはビルド時にゲスト ELF とその Image ID を埋め込みます。証明を生成せず、そのホストが使う値を確認するには、リポジトリルートで次を実行します。

```bash
./zkvm/target/release/host --print-image-id --json
```

出力には `imageId` と `methodVersion` が入ります。このコマンドは埋め込まれた値を表示するので、どのソースとビルド環境から作ったホストかを別途確認します。変更後の ID を確定するときは、新しいビルド出力先を使い、以前のゲスト成果物を再利用していないことを確かめます。

## Image ID マッピング

検証の期待値は、対象リリースに含まれる `public/imageId-mapping.json` から取得します。
`current` は現行の方式番号（現在は `15`）を示し、`mappings` は方式番号をキーに次の値を保持します。

| フィールド       | 確認できること                                           |
| ---------------- | -------------------------------------------------------- |
| `imageId`        | レシート検証に渡すゲストの識別子                         |
| `guestElfSha256` | 正準ビルドで生成したゲスト ELF のバイト列が一致するか    |
| `risc0Version`   | RISC Zero の版                                           |
| `guestToolchain` | ゲスト用 Rust のリリースタグ                             |
| `canonicalBuild` | ソースと依存の配置を固定する Dockerfile のパスとビルド段 |

正準ビルドは x86_64 上で RV32IM のゲストを生成します。CI は production host の Image ID とゲスト ELF の SHA-256 を表示し、記録と照合します。ゲストが変わるときは、開発者がこの出力をレビューして同じコミットにマッピングを含めます。

## Image ID の解決

API はジャーナルの方式番号を検査し、デプロイ成果物のマッピングから期待値を取得します。
非対応の方式、欠落したエントリ、不正な形式は検証エラーになります。検証環境に `EXPECTED_IMAGE_ID` が設定されている場合は起動時に拒否します。

[公開監査の対象範囲](../reproducibility/audit-bundle.md#公開監査の対象範囲)に含まれるレシートを手元で検証する場合も、監査対象のリリースに対応するソースを用意して実行します。

```bash
./verifier-service/target/release/verifier-service verify --bundle /path/to/bundle.zip \
  --image-id "$(node verifier-service/scripts/read-image-id.mjs public/imageId-mapping.json)"
```

## 検証パイプラインでの役割

検証サービスはレシートラッパーの `image_id` を期待値と比較し、さらに暗号学的な `Receipt::verify` を行います。単に JSON の文字列が一致したことを証明検証の代わりにはしません。

アプリは `stark_image_id_match` と `stark_receipt_verify` の両方を必須とし、レポート・集計結果側の ID の整合も確認します。それらが成功しても、投票の記録、入力の完全性、表示の得票数に対する確認が残ります。

## ゲスト更新とコンテナ更新

ゲストが変わる更新では、新しい Image ID を確定し、マッピング、検証側の期待値、生成するレシートをそろえます。片側だけの更新では、新旧の不一致として検証できなくなります。

一方、ゲストが変わらないコンテナの起動処理の更新なら、コンテナ digest が変わっても Image ID は変わらないことがあります。AWS はこの二つを別々に検査します。コンテナの出所と実行許可は[イメージ署名](../aws/image-signing.md#image-id-との関係)、ゲストの実行結果は Image ID に対するレシート検証で確認します。

<!-- source: public/imageId-mapping.json, packages/verification/src/verification/expected-image-id.ts, packages/verification/src/verification/engine/evaluate-checks.ts, apps/api/src/server/api/handlers/verificationRun.ts, packages/zkvm-contract/src/zkvm/journal-guards.ts, verifier-service/src/lib.rs, infra/terraform/bootstrap/app-pipeline-scripts/build-prover-image.ts -->
