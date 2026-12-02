# 検証サービス

`verifier-service` は、レシートと期待する Image ID を受け取り、RISC Zero の `Receipt::verify` を実行する Rust CLI です。判定に使うジャーナルを渡すと、レシート内のジャーナルとの比較も行います。ホストによる証明生成とは独立して動きます。

アプリはこの CLI をサーバー側で呼び出し、ブラウザへ結果を返します。

## 検証フロー

```mermaid
flowchart TB
  R[レシートを読み込む] --> M[Image ID のメタデータを照合]
  M --> V[期待 Image ID で<br/>暗号学的に検証]
  V --> J[レシート内のジャーナルを<br/>渡された値と比較]
  J --> O[成功・失敗・開発用を報告]
```

メタデータの照合は、証明を検証する前の確認です。レシートがどのゲストの実行結果かは、続く暗号学的検証が決めます。

### 入力形式の解決

| 入力          | 読み取るもの                                                 |
| ------------- | ------------------------------------------------------------ |
| JSON ファイル | レシート本体、または `receipt` フィールドで包んだレシート    |
| ディレクトリ  | `receipt.json` または `*-receipt.json`（名前順で最初の一つ） |
| ZIP           | 名前の末尾が `receipt.json` のエントリ（格納順で最初の一つ） |

名前の照合は大文字と小文字を区別しません。ZIP として読むのは、拡張子が `.zip` のファイルです。レシートと、ZIP から取り出すレシートのエントリは 64 MiB、ZIP は 256 MiB、ZIP のエントリ数は 10,000 が上限です。

非開発用のレシートには、JSON のトップレベルに文字列の `image_id` が必要です（`receipt.imageId` は使いません）。検証サービスは、この値を正規化して期待 Image ID と照合した後、レシート本体を検証します。

公開 ZIP としての検査は、アプリが別に行います。AWS のワーカーは、取得した ZIP の[構造と公開範囲](../verification/bundle-structure.md)を検査してから展開し、展開先のディレクトリを検証サービスへ渡します。実証明を使うローカルの同期集計は、非公開の作業ディレクトリを先に検証し、そのあとで公開 ZIP を作って検査します。

### Image ID の照合と開発用レシート

`InnerReceipt::Fake` は開発用のレシートです。文字列の `image_id` があり、期待値と異なれば、Fake でも `failed` です。Fake の場合に限りメタデータがなくても暗号学的検証の分岐へ進み、検証が成功するか `InvalidProof` で拒否されたときは `dev_mode`、その他の失敗は `failed` として報告します。ジャーナルを渡した場合は、続く[ジャーナルの比較](#ジャーナルの比較)で値が違えば、`dev_mode` は `failed` に変わります。

非 Fake はメタデータ欠落を拒否します。メタデータが一致し、`Receipt::verify(expected_image_id)` が成功した場合だけ `success` です。production feature は SDK の開発モードを無効にします。どのビルドでも、Fake の報告は `dev_mode` か `failed` です。

### STARK 検証の実行

成功した検証は、レシートの証明が有効で、その内部のジャーナルが期待するゲストの実行結果に結びつくことを確認します。ゲストが全票を受け取ったか、表示値がジャーナルと一致するかは、ジャーナルの内容を使ってアプリが別途確認します。

### ジャーナルの比較

ジャーナルを渡された `verify` は、検証に使ったレシートからジャーナルをデコードし、ゲストが出力する 19 項目を渡された値と比較します。UUID は大文字と小文字の違いを、ハッシュは接頭辞の有無と大文字・小文字の違いを吸収して値で比べ、得票数は順序どおりに比べます。保存値に付く `imageId` はゲストの出力に含まれず、[`stark_image_id_match`](../verification/checks-catalog.md#stark_image_id_match) が扱います。

一致した場合は、レシートの判定（`success` または `dev_mode`）をそのまま返します。一つでも違う場合は `failed` で、違った項目名を `errors` に入れます。現行の `methodVersion` としてデコードできない場合も `failed` で、`errors` にはデコードの診断が入ります。渡されたジャーナル自体が形式に合わない場合は、レポートを出さずに終了コード 1 で終わります。アプリの検証とローカル監査は、どちらもこの比較を使います（[呼び出し経路](#呼び出し経路)）。

## 検証済みジャーナルの取得

`decode-journal` は、レシートを一度読み込んで検証し、成功した同じレシートのジャーナルを現在の Rust 契約でデコードします。レシート内の値そのものを確認するときに使います。

コマンドと出力先の指定方法は、公開リポジトリの[検証サービスの CLI 手順](https://github.com/hwatanabe-jp/stark-ballot-simulator-public/blob/main/verifier-service/README.md#cli-usage)を参照してください。

期待 Image ID は、[マッピングとビルド由来](image-id.md)を確認して設定します。このコマンドは開発用レシート、検証失敗、Image ID 欠落、現行でない `methodVersion` を拒否します。

出力はホストと同じ camelCase JSON で、検証済みの `imageId` を含みます。UUID とハッシュはバイト配列なので、公開 `journal.json` の UUID・16 進数文字列とは表現が異なります。値の比較は、`verify` にジャーナルを渡して行います（[ジャーナルの比較](#ジャーナルの比較)）。

## 検証レポート

`verify` は、検証が完了した試行について JSON レポートを出します。呼び出し側は終了コードとレポートの両方を確認します。

| 終了コード | レポートの `status` | 意味                                                                    |
| ---------- | ------------------- | ----------------------------------------------------------------------- |
| 0          | `success`           | 本番用レシートの検証に成功し、Image ID が一致。渡されたジャーナルも一致 |
| 1          | 失敗段階による      | 引数・入力・レポート出力などの処理エラー                                |
| 2          | `dev_mode`          | 開発用 fake receipt を検出                                              |
| 3          | `failed`            | Image ID、証明の検証、ジャーナルの比較のいずれかに失敗                  |

終了コード 1 でも、レポートが生成されている場合があります。たとえば、標準出力へレポートを出した後に `--output` のファイル書き込みが失敗する場合です。正常終了かどうかは、終了コードとレポートの組で判定します。`--quiet` は標準出力を抑えるので、レポートを残すには `--output` を併用します。

| レポートのフィールド           | 内容                                                          |
| ------------------------------ | ------------------------------------------------------------- |
| `status`                       | `success` / `dev_mode` / `failed`                             |
| `verifier_version`             | 検証サービスのバージョン                                      |
| `verified_at`                  | RFC 3339 形式の完了時刻                                       |
| `duration_ms`                  | 処理時間、ミリ秒                                              |
| `expected_image_id`            | 検証に使った期待値                                            |
| `receipt_image_id`             | トップレベルの文字列 `image_id` を正規化した値。なければ null |
| `bundle_path` / `receipt_path` | ディレクトリを除いたファイル名                                |
| `dev_mode_receipt`             | Fake なら true                                                |
| `errors`                       | 診断文字列の配列。空なら省略                                  |

`success` では `errors` を持たず、`dev_mode_receipt=false`、二つの Image ID が一致します。`dev_mode` では `dev_mode_receipt=true` で、レシートの ID が存在すれば期待値と一致します。`failed` は一つ以上の非空の診断文字列を持ちます。`errors` の各文字列は、機械判定用のコードではなく診断用の文です。

### アプリがレポートを受け取る境界

Node.js アダプターが検証結果として読むのは、`--output` に指定したファイルです（最大 1 MiB）。フィールド形式、Image ID、時刻、数値の範囲、ファイル名、status 間の条件を検査したうえで、終了コードとの組が `0/success`、`2/dev_mode`、`3/failed` のいずれかであることを要求します。

さらに、呼び出し時の期待 Image ID とバンドル名に対応するレポートかを確認します。不在、不正、組の不一致は拒否します。API の `verifierResult.report` には、二つのパスフィールドを除いた内容を含めます。

## 呼び出し経路

アプリからの検証要求は、セッションと集計 ID で対象を指定します。検証するバンドルの所在は、サーバーがその集計結果の保存内容から解決します。クライアントが指定できるのは、この二つの識別子だけです。

| 実行経路                   | 検証サービスを呼ぶ場所                                                                        | 渡すジャーナル                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| ローカルの同期集計         | real executor のときに Rust CLI を実行。mock executor では API が `dev_mode` のレポートを作る | これから保存する集計結果のジャーナル                 |
| ローカルの明示的な検証要求 | API が対象のローカルバンドルを使って CLI を起動                                               | 保存済みの集計結果のジャーナル                       |
| AWS の明示的な検証要求     | API が SQS へ依頼し、`verification-worker` が CLI を起動                                      | ワーカーが読み取った、成功済みの集計結果のジャーナル |

AWS での流れ、完了条件、再試行は[検証ワーカー](../aws/verification-worker.md)に示します。検証 POST を再送したときの応答は[検証 API](../api/endpoints.md#post-apisessionssessionidfinalizationsfinalizationidverification)に示します。

## サーバー側検証の信頼境界

ブラウザはこの検証サービスの結果をサーバー経由で受け取るため、その報告を信頼します。独立に再検証するための材料は[証拠の取得と独立検証](../reproducibility/index.md)、画面の他のチェックとの関係は[検証の実行フロー](../verification/design-and-flow.md)に定義しています。

公開 ZIP には、受け取った人が同じ暗号学的検証を実行できるように、検証レポートではなくレシート自体を含めます。全レポート `verification.json` は、別の認証付き API で取得します。

<!-- source: verifier-service/src/main.rs, verifier-service/src/lib.rs, packages/node-adapters/src/verifier-service-client.ts, packages/verification/src/verification/verifier-service-report.ts, apps/api/src/server/api/handlers/verificationRun.ts, infra/lambdas/verification-worker/, apps/api/src/server/api/adapters/proofBundleService.ts -->
