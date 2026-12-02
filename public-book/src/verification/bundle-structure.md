# バンドル構造

`bundle.zip` は、集計結果と入力を照合するための JSON ファイルを含みます。入力の記録、計算の出力、計算を証明するレシートを収録します。

```mermaid
flowchart TB
  P["public-input.json<br/>公開できる入力の記録"] --> C["入力コミットメントを再計算"]
  C --> J["journal.json<br/>集計結果と照合用の値"]
  R["receipt.json<br/>計算の証明"] --> J
  E["election-manifest.json<br/>選挙設定"] --> J
  S["close-statement.json<br/>締切時の掲示板状態"] --> J
```

図の矢印は照合関係です。JSON が互いに一致することに加えて、期待する Image ID に対するレシートの検証と、レシート内のジャーナルとの一致が必要です。レシート内のジャーナルとの一致は、[ローカル監査](../reproducibility/audit-bundle.md)が確認します。

## アーカイブのメンバー

| ファイル                 | 内容                                                                           | 同期生成 | 非同期生成 |
| ------------------------ | ------------------------------------------------------------------------------ | -------- | ---------- |
| `public-input.json`      | 選択肢と乱数を除いた、ゲスト入力の公開監査用レコード                           | 必須     | 必須       |
| `election-manifest.json` | 選挙設定と `electionConfigHash`                                                | 必須     | 必須       |
| `close-statement.json`   | 締切時のログ ID、ツリーサイズ、ルート、時刻とダイジェスト                      | 必須     | 必須       |
| `receipt.json`           | レシート。実証明では、ホストが出力した `{ receipt, image_id }` のラッパー JSON | 必須     | 必須       |
| `journal.json`           | 得票数、除外数、入力コミットメント、ビットマップルートなどの公開出力           | 必須     | 必須       |
| `metadata.json`          | 作成時刻、セッション ID、メソッドバージョンなど                                | 必須     | 含めない   |
| `sth.json`               | 保存する場合の STH スナップショット                                            | 任意     | 含めない   |
| `consistency-proof.json` | 保存する場合の整合性証明                                                       | 任意     | 含めない   |

同期 ZIP は必須 6 ファイルと任意 2 ファイル、非同期 ZIP は必須 5 ファイルだけを認めます。任意の二つは、通常の流れでは生成しません。構成は `public-bundle-manifest.json` に定義しています。許可外ファイルや危険なパスを拒否する規則と、秘密入力を収めない理由は [公開境界](public-boundary.md)に定めています。

`receipt.json` という名前は、開発用レシートにも使います。本番用の証明であることは、期待する Image ID を指定した暗号検証で確認します。

## 公開入力の構造

`public-input.json` は、入力コミットメントの再計算と、選挙設定・締切状態との照合に使います。ゲスト入力の公開できる部分に、形式を示す `schema`・`version` と、`methodVersion` を加えたものです。

| フィールド           | 内容                                             |
| -------------------- | ------------------------------------------------ |
| `schema`             | `"stark-ballot.public_input"`                    |
| `version`            | `"1.1"`                                          |
| `electionId`         | 選挙 ID（UUID）                                  |
| `electionConfigHash` | 選挙設定のハッシュ                               |
| `bulletinRoot`       | 掲示板の最終ルート                               |
| `treeSize`           | 掲示板のスロット数                               |
| `totalExpected`      | 期待する投票数                                   |
| `logId`              | 掲示板のログ ID                                  |
| `timestamp`          | 入力構築時に採用した掲示板スナップショットの時刻 |
| `methodVersion`      | ゲストのメソッドバージョン                       |
| `votes`              | 各票のインデックス、コミットメント、Merkle パス  |

`inputCommitment` は、[入力コミットメント](../protocol/input-commitment.md)で定めるフィールドとバイト表現から再計算します。それ以外の項目の確認方法は、[フィールドごとの表](../protocol/input-commitment.md#public-inputjson-と公開監査アーティファクトとの関係)に示します。

`journal.json` は、ゲスト出力を UUID・hex・camelCase のフィールドへ変換した公開表現です。実証明のレシート内部のジャーナルは RISC Zero のシリアライズ形式を使うため、照合はデコードした値どうしで行います。[ゲストプログラム](../zkvm/guest-program.md#ジャーナル出力)に論理フィールドと表現の関係を示しています。

## 同期バンドルと非同期バンドルの違い

ローカルの同期生成では、TypeScript の処理がホストの出力から公開 JSON を構築し、選挙設定・締切状態・入力コミットメント・ジャーナルの整合を確認して ZIP を作ります。保存先はセッションと集計ごとのローカルディレクトリです。

AWS の非同期生成では、GPU 関数が入力を S3 から取得し、ホストを実行します。その後、Rust の `prover-artifacts` が秘密入力とホスト出力を検査して公開 JSON（`journal.json`、`public-input.json`、`election-manifest.json`、`close-statement.json`）を構築し、生成済みの JSON を読み直して正準ハッシュと相互整合性を確認します。シェルは検査済みのファイルから ZIP を作り、完成後の構成検査を経て S3 へアップロードします。

コールバックは ZIP からジャーナル、レシート、公開入力、マニフェスト、締切ステートメントを復元し、利用可能なビットマップの隣接オブジェクトも検査して保存します。ジャーナルのカウントは、ゲストが返した値のまま保存します。検証レポートは、その後の STARK 検証でワーカーが保存した時点から取得できます。

Rust の変換処理は、method version 15 の出力だけを受け付けます。非同期処理の完了・再試行の条件は [非同期プローバー](../aws/async-prover.md)に示します。

## バンドルディレクトリ構造

### 同期モード（ローカルファイルシステム）

次は内部の保存ディレクトリです。配布用の ZIP と、ZIP の外に置く保護対象のファイルを同じ場所に保存します。配布するファイルは冒頭のメンバー表に従います。

```text
{VERIFIER_WORK_DIR}/{sessionId}/{finalizationId}/
  input.json
  public-input.json
  election-manifest.json
  close-statement.json
  journal.json
  receipt.json
  metadata.json
  included-bitmap.json
  seen-bitmap.json
  verification.json
  bundle.zip
```

ビットマップのファイルは計上・提示の保存証拠で、executor がビットマップを返した場合だけ保存します。`verification.json` は検証後のレポートです。ZIP の内容は、冒頭のメンバー表だけで決まります。

### 非同期モード（S3）

```text
s3://{BUCKET}/sessions/{sessionId}/{finalizationId}/
  input.json
  {inputBase}-receipt.json
  {inputBase}-output.json
  public-input.json
  election-manifest.json
  close-statement.json
  included-bitmap.json
  seen-bitmap.json
  bundle.zip
  verification.json
  failure-marker.json
```

`inputBase` はコンテナの一時入力名に由来します。ホストの生出力名と、ZIP 内の固定名 `receipt.json` / `journal.json` は異なります。ZIP 内の `journal.json` は、`{inputBase}-output.json` から作ります。

この一覧は、異なる時点に保存されるファイルを一つにまとめたものです。ビットマップは、ホストがルートの一致を確認できた場合だけ保存します。レポートは、検証後の保存に成功した場合に存在します。`failure-marker.json` は内部診断で、開始許可を得たコンテナが非ゼロ終了した場合に保存を試みます。

## アーカイブの再現性

同期 ZIP は、エントリ時刻をゼロに固定し、ファイル名順で追加して、時刻と順序による差をなくします。非同期のシェルは `zip -r` を使うため、ZIP 全体のバイト列は実行ごとに変わり得ます。監査が照合するのは、ZIP の中のファイルの内容です。

取得した ZIP を安全に展開し、レシートと各 JSON を照合する手順は、[ZIP のローカル検証](../reproducibility/audit-bundle.md)に示しています。

<!-- source: packages/verification/src/verification/public-bundle-manifest.json, packages/verification/src/verification/public-bundle-manifest.ts, packages/verification/src/verification/verification-bundle.ts, packages/node-adapters/src/verification-bundle.ts, zkvm/host/src/artifacts.rs, zkvm/host/src/bin/prover-artifacts.rs, packages/aws-adapters/src/finalize/async-prover-artifacts.ts, infra/docker/entrypoint.sh, infra/docker/prover-failure-marker-contract.json, infra/lambdas/finalization-writer/handler.ts, packages/aws-adapters/src/aws/bundle-restore.ts, infra/lambdas/verification-worker/handler.ts, apps/api/src/server/api/routes/definitions.ts, apps/api/src/server/api/handlers/verificationBundles.ts -->
