# ホストと証明生成

ホストは、サーバーが保存した opening と掲示板の記録を入力として読み、ゲストの実行と証明生成を行います。実行後は、レシートと公開出力を書き出します。

各票の入力には、掲示板上の位置、選択肢、投票時の乱数、コミットメント、最終掲示板への包含証明が必要です。包含証明は、投票時点のツリーに対するものではなく、最終掲示板に対するものを使います。

## パイプライン全体像

```mermaid
flowchart TB
  V[保存した投票と opening] --> I[TypeScript が入力を構築]
  B[最終掲示板と包含証明] --> I
  I --> H[Rust ホスト]
  H --> G[ゲスト実行と証明生成]
  G --> R[レシート]
  G --> J[デコードした公開出力]
  R --> A[配布用ファイルを構築・検査]
  J --> A
```

入力を作る TypeScript、計算を証明する Rust、配布用ファイルを作る処理は、それぞれ受け渡し先で内容を検査します。集計の成功は、ホストの終了コードに加えて、出力の形式と整合性の確認で判定します。レシートの暗号学的検証は[検証サービス](verifier-service.md)が担当します。

## 入力構築

### 現行 PoC の選挙構成

デモのセッションは A〜E、ユーザー 1 票とボット 63 票、合計 64 スロットです。最終的な掲示板ツリーの深さは 6 になります。この構成は `contract-constants.ts` と `election-config.ts` に定義します。

64 はデモの選挙設定の値です。Merkle アルゴリズムとゲストが扱える大きさは、[入力の上限](guest-program.md#入力の境界条件)で決まります。入力は選挙設定の `totalExpected` と掲示板の `treeSize` を別々に持ち、検証側で一致を確認します。

### セッションデータからの抽出

入力ビルダーは、保存済みの最新 STH スナップショットからルート、サイズ、時刻を取得します。保存済みのスナップショットを使えない場合は、票を位置の順にたどって掲示板の履歴を組み立て直し、その最後の状態を使います。除外のシナリオのように位置が飛ぶ入力では、現在の掲示板のルートとサイズに、最後の投票時刻（なければ現在時刻）を組み合わせます。選挙設定とそのハッシュの一致を確認し、保存した各票の選択肢を A=0〜E=4 に変換します。その票の元の掲示板インデックスを使って、最終状態への包含証明を取得します。

通常の入力ではインデックスが 0 から連続することを要求します。S1 の除外では、位置 0 を外した残りを、元の位置 1〜63 のまま渡します。掲示板は 64 スロットなので、ゲストは位置 0 を未提示として数えます。

### Merkle パスの解決戦略

入力構築に使うのは、そのセッションの掲示板から取得し、リーフ位置とツリーサイズを照合できた包含証明だけです。取得に失敗した場合や照合が合わない場合は、入力構築を中止します。

## ホストプログラムの実行

TypeScript のアダプターは、UUID とハッシュの文字列をバイト配列へ変換し、Rust が読む JSON を作ります。ホストは固定長配列と現在の入力フィールドを検査し、`ExecutorEnv` へ直列化して、組み込まれたゲストを実行します。ホストは、64 MiB を超える入力ファイルを JSON の解析前に拒否します。この上限は、ゲストが構造から見積もる[入力サイズの上限](guest-program.md#入力の境界条件)とは別に適用します。

正常に証明を生成すると、ホストはレシート内部のジャーナルをデコードして、出力 JSON を作ります。

| ファイル             | 内容                                                         |
| -------------------- | ------------------------------------------------------------ |
| `*-receipt.json`     | `{ "receipt": ..., "image_id": "0x..." }` のレシートラッパー |
| `*-output.json`      | デコードしたジャーナルと Image ID                            |
| `*-bitmap.json`      | 計上した位置の非公開ビットマップ                             |
| `*-seen-bitmap.json` | 提示された位置の非公開ビットマップ                           |

ビットマップは入力から再構成し、ゲストの公開ルートとの一致を確認できた場合に書き出します。出力の UUID・ハッシュを配布用の文字列表現にする処理は、ホストの生出力を受け取ったアダプターや artifact 生成処理が行います。

Image ID の確認には `host --print-image-id --json` を使います。このコマンドは、埋め込まれた値を表示して終了します。

## 同期モード

ローカルの実証明プロファイルでは、Node.js が `zkvm/target/release/host` を子プロセスとして起動し、終了を待ちます。shell を介さず引数を渡し、専用の POSIX プロセスグループで起動します。

入力と出力は `.zkvm-temp/` に置きます。アダプターは出力の現在のフィールド集合を検査し、欠落や未知のフィールドを拒否してから、アプリ用の値へ変換します。UUID は文字列、ハッシュは `0x` 付き 16 進数へそろえます。

### 終了と一時ファイル

ローカルホストの証明の期限は 1,800 秒です。期限到達またはホスト終了時には、所有するプロセスグループへ SIGTERM を送り、最大 5 秒待ってから SIGKILL、さらに最大 1 秒待ちます。残ったプロセスの終了を確認できた場合だけ、成功として扱います。これは Linux、WSL、macOS の POSIX グループを対象にした後始末です。

成功・失敗のどちらでも、入力と四つの出力ファイルの削除を試みます。ファイルがすでにない場合は正常とみなし、それ以外の削除失敗は、パスや元のエラーを含まない警告として記録します。起動失敗、非ゼロ終了、外部シグナル、期限切れ、サーバー停止、出力欠落を区別して扱います。

## 非同期モード

AWS では、状態機械が署名を確認して Lambda Managed Instances の GPU 関数を同期呼び出しし、関数の中でホストを実行します。ホストの入出力の形式は同期実行と共通です。受付から結果保存までの流れ、期限、再試行は[非同期プローバー](../aws/async-prover.md)が定義します。

非同期の入力ファイルは、通常のゲスト入力に加えて `election_config` を含みます。ホスト CLI では省略可能ですが、非同期の公開ファイル生成には必要です。内側の設定キーは camelCase を使います。コンテナは、ホストの出力から公開ファイルと ZIP を作ります。その手順と検査は[バンドル構造](../verification/bundle-structure.md#同期バンドルと非同期バンドルの違い)に示します。

証明の生成と検証は別の処理です。AWS では、検証の要求を受けた[検証ワーカー](../aws/verification-worker.md)がレシートを検証します。

## 開発モードの動作

開発時は、入出力の修正確認に伴う証明生成の待ち時間を省くため、mock executor や fake receipt を使えます。実行方式と得られる証拠は次のように異なります。

| 実行するもの                          | 得られる証拠                        |
| ------------------------------------- | ----------------------------------- |
| Rust ホストを起動しない mock executor | 動作確認用の代替データ              |
| 開発モードを許す Rust ホスト          | 暗号学的保証を持たない fake receipt |
| production feature のホスト           | 実際の STARK レシート               |

ホストと証拠の組は、起動時に確定する [runtime profile](../aws/runtime-boundary.md#実行プロファイル)で決まります。

開発用ホストは `RISC0_DEV_MODE=1` で証明を作らずに fake receipt を返せます。production feature のビルドは、この開発モードを無効にしています。AWS entrypoint は対象の production プロファイルを要求し、ホストの環境から開発モード指定を除去します。

fake receipt は入出力の形式を試すための材料で、計算の暗号学的な証拠にはなりません。検証サービスは、fake receipt を `dev_mode` か `failed` として報告します（[条件](verifier-service.md#image-id-の照合と開発用レシート)）。

<!-- source: packages/zkvm-contract/src/zkvm/contract-constants.ts, packages/zkvm-contract/src/zkvm/election-config.ts, packages/zkvm-contract/src/zkvm/host-io.ts, tooling/repository/repository-boundaries.test.ts, packages/application/src/zkvm-input/input-builder.ts, packages/aws-adapters/src/finalize/async-prover-artifacts.ts, packages/aws-adapters/src/finalize/artifact-key-layout.ts, packages/node-adapters/src/zkvm/executor.ts, packages/node-adapters/src/zkvm/host-process.ts, packages/runtime-config/src/env/runtimeProfile.ts, packages/api-contract/src/routes/inventory.ts, zkvm/host/src/main.rs, zkvm/host/src/artifacts.rs, zkvm/host/src/bin/prover-artifacts.rs, infra/docker/entrypoint.sh, infra/terraform/app/step_functions.tf, infra/terraform/app/prover.tf, infra/terraform/app/variables.tf -->
