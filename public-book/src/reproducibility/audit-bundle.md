# ローカル監査手順（Ubuntu）

検証画面で取得した `bundle.zip` を、サーバーの検証結果から独立して手元で監査する手順です。対応する公開ソースの `scripts/docs/audit-bundle.sh` を使います。このスクリプトは、アプリと同じ ZIP 読み取り・データ検査・入力コミットメント計算で ZIP を検査し、STARK レシートの暗号検証には Rust の `verifier-service` を使います。

## 公開監査の対象範囲

公開監査の対象は、`public/imageId-mapping.json` の方式 15 に登録された Image ID `0x8a7dc3e62810a174379a329a82433edde1a4a669104ca91614a3d738b2990cb2` のゲストからです。それ以前の登録で生成されたレシートの検証には、生成時の登録情報が必要です。このリポジトリはその登録情報を配布していません。

## 1. ソースとツールを用意する

検証したいリリースに対応する [公開ソース](https://github.com/hwatanabe-jp/stark-ballot-simulator-public) を取得し、そのルートで作業します。必要なのは Ubuntu 22.04 / 24.04、Node.js 26 系、npm、Rust と次のビルド用ツールです。`install-corepack.sh` は、Corepack の配布ファイルを SHA-512 で照合してから npm でインストールします。

```bash
sudo apt update
sudo apt install -y build-essential pkg-config libssl-dev curl ca-certificates
bash .github/actions/setup-node-pnpm/install-corepack.sh
corepack enable
corepack install
pnpm install --frozen-lockfile
```

pnpm のバージョンは、ルートの `package.json` にある `packageManager` から Corepack が解決します。Rust がまだなければ導入します。

```bash
curl https://sh.rustup.rs -sSf | sh -s -- -y
source "$HOME/.cargo/env"
```

リポジトリ内では `rust-toolchain.toml` が指定する Rust を使います。Rust の導入後も、以降のコマンドはリポジトリのルートで実行してください。

## 2. production 用の検証サービスを作る

```bash
cargo build --manifest-path verifier-service/Cargo.toml --release --features production
```

`production` feature は RISC Zero の開発モードを無効にします。生成先は `verifier-service/target/release/verifier-service` です。すでに別用途でビルドしたバイナリがあっても、このコマンドで production 用にビルドしてから監査します。

## 3. ZIP を検査する

ダウンロードした ZIP のファイル名に置き換えて実行します。

```bash
bash scripts/docs/audit-bundle.sh "$HOME/Downloads/stark-ballot-verification-bundle-REPLACE.zip"
```

スクリプトは、毎回新しい一時ディレクトリに ZIP をコピーし、六つの検査を順に実行します。失敗した検査があれば、そこで停止します。終了時に表示する `Audit files:` の場所には、対象 ZIP と、その時点までに展開したファイル、生成できた検証レポートが残ります。

期待 Image ID は、スクリプトがジャーナルの方式番号を確認したうえで、作業中のソースの `public/imageId-mapping.json` から読み取ります。非対応の方式や、欠落・不正なマッピングは、検証サービスを呼ぶ前にエラーになります。期待値をソースから決める理由は [Image ID とゲストの識別](../zkvm/image-id.md)に示します。

## 検査項目

| 検査            | 確認内容                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| 1. ZIP          | 同期・非同期いずれかの構成の必須ファイルがそろい、不正なパス、重複、許可していないファイルがない     |
| 2. 期待値       | ジャーナルの方式番号がソースの現行の方式と一致し、マッピングから期待 Image ID を読み取れる           |
| 3. 証明         | 検証サービスがレシートの検証に成功し、レポートの期待 Image ID と ZIP 名が今回の呼び出しと一致する    |
| 4. 出力         | レシートから読み出した出力が `journal.json` の証明に結び付く全フィールドと一致し、票数の条件も満たす |
| 5. 選挙と掲示板 | 公開入力、選挙設定、締切ステートメント、ジャーナルの ID・ハッシュ・ルート・票数・STH が整合する      |
| 6. 入力         | 公開入力から再計算した `inputCommitment` が、ジャーナルの値と一致する                                |

検査 1 は、メモリに読み込んだ同じバイト列を検査してから展開します。ZIP の読み取り処理は、各ファイルの展開後サイズを 64 MiB、合計を 512 MiB、エントリー数を 10,000、パスを 4,096 バイトに制限します。そのうえで、許可するファイル名と数を公開バンドルの規則で絞ります。

検査 3 と検査 4 は、検証サービスの `verify` を一度実行して行います。`journal.json` は、ジャーナルの形式検査を通ったものだけを `verify` に渡し、通らなければ検査 3 で停止します。`verify` は、レシートを検証し、同じレシートから読み出した出力と値を比較します。検査 3 は、本番用レシートの検証そのものが成功し、レポートの期待 Image ID と ZIP 名が今回の呼び出しと一致すれば成功です。形式と終了コードの組は、アプリと共通のレポート読み取り処理が検査します。開発用レシートの結果（`2/dev_mode` と、開発用レシートの `3/failed`）、比較とデコード以外の理由による `3/failed`、組の不一致では、検査 3 で監査が停止します。

検査 4 は、まず `verify` が行った比較の結果を確かめます。比較するのは、選挙 ID・設定ハッシュ、掲示板ルートと STH、各票数、候補別集計、ビットマップルート、入力コミットメント、方式のバージョンです。値の違うフィールドがあれば、その名前を表示して停止します。本番用レシートの出力をデコードできない場合も、ここで停止します。`journal.json` はレシートとは別のファイルなので、証明の出力であることをこの比較で確かめます（[ジャーナルの信頼モデル](../zkvm/guest-program.md#ジャーナルの信頼モデル)）。

票数については、まずジャーナルの形式検査が、`validVotes + invalidVotes = totalVotes` や `rejectedRecords = invalidVotes` などの関係を確認します。そのうえで、`excludedSlots`、`missingSlots`、`invalidPresentedSlots` がゼロであること、`totalExpected = treeSize`、`totalVotes > 0`、候補別の `verifiedTally` の合計が `validVotes` と等しいことを確認します。位置数とレコード数の違いは[ゲストプログラム](../zkvm/guest-program.md)の定義に従います。

## 監査の成功が示す範囲

六つの検査が成功すると、`Bundle audit passed` と表示します。この表示は、ローカルで検証した証明と ZIP の公開データが、上記の条件で整合したことを示します。S1 のように票が欠けた ZIP は、レシートの検証に成功した場合も、検査 4 の票数の条件で停止します。

S2 の表示の改変は、検証画面のチェックが、表示用の得票数とジャーナルを比べて検出します。表示用の `presentation.tally` は検証 API が返す値で、ZIP の監査はこの比較を含みません。S2 は証明に使う入力を変えないため、S2 の ZIP の監査結果は、S0 の場合と同じになります。

検証画面の四段階の判定は、検証 API の応答とブラウザの手元データから行い、ZIP の監査とは独立です。判定には、ZIP にない情報も使います。投票時にブラウザへ保存した選択肢、乱数、投票の記録（`voteId`、位置、ルート）、サーバーが保存した投票時のルートとの照合、自票のビットマップ証明、設定された照合先との [STH の照合](../protocol/sth-digest.md)の結果です。

## 失敗時の対応

引数の誤り、ZIP が通常のファイルでない場合、Node.js・pnpm・検証サービスの実行ファイルがない場合は、検査を始める前に終了コード 2 で終了します。この場合、監査ディレクトリは作られません。

検査が失敗した場合は、表示された検査番号とエラー、`Audit files:` にある対象データを確認します。期待値を受け取った ZIP の値に合わせたり、失敗した検査を省略したりして続行しないでください。同じコマンドで再実行すると、新しい監査ディレクトリが作られます。

<!-- source: scripts/docs/audit-bundle.sh, scripts/docs/audit-bundle.ts, scripts/docs/audit-bundle.test.ts, apps/web/src/routes/verify/page.tsx, apps/web/src/routes/verify/lib/verification-data.ts, apps/web/src/api/artifacts.ts, apps/api/src/server/api/handlers/verify.ts, apps/api/src/server/api/handlers/verificationBundles.ts, packages/api-contract/src/schemas/verification.ts, packages/node-adapters/src/verification-bundle.ts, packages/node-adapters/src/zip.ts, packages/verification/src/verification/public-bundle-manifest.json, packages/verification/src/verification/public-bundle-manifest.ts, packages/verification/src/verification/verification-bundle.ts, packages/verification/src/verification/public-audit-artifacts.ts, packages/verification/src/verification/verifier-service-report.ts, packages/verification/src/verification/local-cast-checks.ts, packages/verification/src/verification/verification-checks.ts, packages/verification/src/verification/engine/evaluate-checks.ts, packages/verification/src/verification/verification-presentation-policy.ts, packages/verification/src/verification/verification-summary.ts, infra/docker/entrypoint.sh, verifier-service/Cargo.toml, verifier-service/src/lib.rs, public/imageId-mapping.json, packages/zkvm-contract/src/zkvm/types.ts -->
