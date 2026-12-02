# STH ダイジェスト

STH ダイジェストは、掲示板のログ ID、票数、時刻、ルートから計算するハッシュです。別の記録源が保持する値と比較し、掲示板の状態が一致するかを検証します。STH は Signed Tree Head に由来する名前です。この実装が確認するのはダイジェストの一致で、署名の検証は行いません。

利用者ごとに異なる掲示板を提示する状態をスプリットビューと呼びます。たとえば、ある利用者には 64 票、別の利用者には特定の票を除いた 63 票を提示した場合、それぞれの掲示板に含まれる票の包含証明は成立しますが、二つの掲示板の状態は異なります。

スプリットビューを検出できるのは、比較先が運営サーバーとは別の観測を保持している場合です。公開デモの比較先は同じサーバーなので、確認できるのは同じサーバーが返す値どうしの一致までです（[設定](#設定)）。

## 締切状態とジャーナルの対応

ゲストは入力のログ ID、票数、時刻、ルートからダイジェストを計算し、公開出力の `sthDigest` に記録します。サーバーは同じ締切状態を `close-statement.json` にまとめます。

```mermaid
flowchart TB
  C[締切時の掲示板状態] --> G[ゲストがハッシュ計算]
  G --> J[ジャーナルの sthDigest]
  C --> S[close-statement.json]
  J --> CMP[値を照合]
  S --> CMP
  T[別の記録源の STH] --> CMP
```

締切記録とジャーナルの一致は、集計がどの掲示板状態を参照したかを確かめる必須条件です。外部ソースとの一致は、その状態を別の記録と照合する追加の確認です。

## ダイジェストフォーマット

```text
sth_digest = SHA-256(
    log_id           // 32 バイト
    || tree_size     // u32 LE、4 バイト
    || timestamp     // u64 LE、8 バイト、Unix 時刻ミリ秒
    || bulletin_root // 32 バイト
)
```

入力は合計 76 バイトです。LE はリトルエンディアン、すなわち整数の下位バイトから並べる方式です。ダイジェストには専用タグを付けず、次のログ ID と固定の並びで対象を区別します。

## ログ ID

```text
log_id = SHA-256(UTF-8("stark-ballot:bulletin-log|v1.0") || seed)
```

ログ ID は掲示板の存続中に変わらない識別子です。これをダイジェストに含めることで、票数やルートが同じでも、別の掲示板の締切状態と区別できます。

## STH 応答の照合条件

検証 API は設定済みソースから応答を取得し、ジャーナルの値と照合します。この照合の結果を「合意」と呼びます。一つの検証者が手元で行う判定で、分散合意プロトコルとは別のものです。

| 応答フィールド        | 照合方法                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------- |
| `sthDigest`           | 必須。ジャーナルと一致を要求                                                                |
| `bulletinRoot`        | 指定された場合、ジャーナルと一致を要求                                                      |
| `treeSize`            | 指定された場合、ジャーナルと一致を要求                                                      |
| `timestamp` / `logId` | 指定された場合は型だけを検査（`timestamp` は 0 以上の整数、`logId` は空白以外を含む文字列） |

外部応答はこの 5 フィールドだけからなる平坦なレコードです。`sthDigest` 以外は省略できます。未知のキー、別名、ラッパーで包んだ応答は拒否します。

成功には、必要な最小一致数と、比較した全レコードの一致の両方を要求します。一件でも不一致、設定済みソースの取得失敗、不正な応答、利用不能があれば成功を阻止します。判定の詳細は [`recorded_sth_third_party`](../verification/checks-catalog.md#recorded_sth_third_party)に定義しています。

## 設定

| 環境変数               | 意味                                                      | 未指定時   |
| ---------------------- | --------------------------------------------------------- | ---------- |
| `VITE_STH_SOURCES`     | カンマ区切りのソース URL または同一サーバー用テンプレート | 照合しない |
| `VITE_STH_MIN_MATCHES` | 必要な最小一致数                                          | 2          |

ソース未設定では `recorded_sth_third_party` は任意チェックの `not_run` になります。本番用の証明で必須チェックがすべて成功した場合、最終表示は Warning です。設定した場合は必須になり、Verified の表示には必要な数の一致が要ります。この設定で有効になるのは、上の表の照合だけです。同一サーバー用テンプレートだけを設定した場合、検証画面はこのチェックの行に、照合先がこのサーバーであることを表示します。

### 同一オリジンと外部 HTTPS の照合先

同一サーバー用の相対ソースとして使えるのは `/api/sessions/:sessionId/bulletin/sth` です。任意で `auditorId` クエリを一つ付けられます。API はこの照合を、HTTP 通信を介さずに、現在のセッションから STH の値を直接取り出して行います。

このパスを通常の HTTP API として呼ぶ場合は `X-Session-Capability` が必要です。集計成功済みのセッションについて `{ data: { sth: { ... } }, meta }` の応答を返します。この応答形式は、外部ソースに要求する平坦なレコードとは異なります。

絶対 HTTPS URL は、アプリと同じオリジンを指していても外部ソースとして取得します。セッションの認証情報を送らないので、その取得先はセッション認証なしで照合用レコードを返す必要があります。

同一サーバーが返す `timestamp` は `session.voting.lastActivityMs` で、ジャーナルのダイジェスト生成に使った時刻と異なる場合があります。このため、照合には応答の `sthDigest` を使い、上表の条件で比べます。

同一サーバーと照合する場合は、`VITE_STH_SOURCES=/api/sessions/:sessionId/bulletin/sth` と `VITE_STH_MIN_MATCHES=1` を指定します。AWS の配備は、開発環境と本番環境のどちらもこの構成です。スプリットビューの検出には、冒頭で述べた独立した比較先を追加する必要があります。

<!-- source: packages/verification/src/verification/sth-verifier.ts, apps/api/src/server/api/adapters/sthProvider.ts, apps/api/src/server/api/handlers/sth.ts, apps/api/src/server/api/handlers/verify.ts, packages/api-contract/src/schemas/bulletin.ts, packages/runtime-config/src/env/nodeSthPublicRuntimeConfig.ts, packages/zkvm-contract/src/zkvm/types.ts:computeSTHDigest, packages/zkvm-contract/src/zkvm/log-id.ts, zkvm/methods/guest/src/sth.rs, packages/verification/src/verification/public-audit-artifacts.ts, packages/verification/src/verification/verification-bundle.ts, infra/docker/entrypoint.sh, packages/verification/src/verification/verification-checks.ts, packages/verification/src/verification/engine/evaluate-checks.ts, packages/application/src/finalize/finalization-result.ts -->
