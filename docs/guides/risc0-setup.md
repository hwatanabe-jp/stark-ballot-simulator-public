# RISC Zero セットアップガイド

このガイドでは、STARK Ballot Simulatorで使用するRISC Zero zkVMの開発環境を、**このリポジトリのバージョンに合わせて**セットアップする手順を説明します。

実 zkVM または Rust 側の作業を行う場合に、本ガイドを使用してください。
通常のローカル mock 開発は、[ルート README](../../README.md) の Node.js / pnpm
手順で `pnpm dev` を実行できます。RISC Zero のセットアップは不要です。

## 正準ビルドとローカル開発

CLI で方式 15 のレシートを生成・検証するときは、x86_64 Linux 上で Docker Buildx を使い、
[正準ビルド](../../zkvm/README.md#canonical-x86_64-build)から用途に合う実行ファイルを取得します。
同じ Dockerfile の固定パスで作ったゲストの ImageID と ELF の SHA-256 を、
`public/imageId-mapping.json` の方式ごとの値に照合します。

以下は Rust ワークスペースのテストと単体 fixture 用の手順です。Rust Tests CI と同じ
ツールをソースから導入するには、rustup、Git、ツールのダウンロード環境が必要です。

## 1. Rustツールチェーンのインストール

このリポジトリは `rust-toolchain.toml` で host Rust **1.100.1** を固定しています。

```bash
rustup toolchain install 1.100.1
rustup component add rustfmt clippy --toolchain 1.100.1
rustc --version
```

`rustc --version` が `1.100.1` になっていればOKです。

## 2. rzup のインストール

RISC Zero **3.1.0** と同じ release tag から `rzup` をインストールします。

```bash
tools_dir="$(mktemp -d)"
git clone --depth 1 --branch v3.1.0 https://github.com/risc0/risc0.git "$tools_dir"
(
  cd "$tools_dir" || exit 1
  test "$(git rev-parse HEAD)" = "22c5fb90522cb4d9427d4af6c05e747d20be2b7f" &&
    env -u RUSTUP_TOOLCHAIN cargo install --locked --path rzup --no-default-features --features cli,install
)
rzup --version
```

## 3. RISC Zero ツールチェーンのインストール

プリビルド済みのツールチェーンを利用できるプラットフォームでは、次を実行します。

```bash
rzup install rust 1.97.0
rzup install r0vm 3.1.0
rzup install cargo-risczero 3.1.0
cargo risczero --version
```

host Rust `1.100.1` と guest toolchain は別物です。`rzup install rust
1.97.0` は RISC Zero の guest toolchain tag `r0.1.97.0` を選びます。
初回はダウンロードと
ビルドで時間がかかります。

## 4. このリポジトリの zkVM をビルドして動作確認

用途に合わせて、次のどちらか一方を選びます。

### 開発用スモークテスト

ルートから dev-mode 対応の host をビルドし、`RISC0_DEV_MODE=1` で実行します。

```bash
pnpm build:zkvm:dev-mode
RISC0_DEV_MODE=1 ./zkvm/target/release/host zkvm/test-data/test-fixture-valid.json
```

`zkvm/` 直下で Cargo を使用する場合は、`production` feature を付けません。

```bash
cd zkvm
cargo build --release -p host
RISC0_DEV_MODE=1 ./target/release/host test-data/test-fixture-valid.json
```

このモードが生成するのは fake receipt であり、production STARK proof ではありません。

### Production proof

ルートから production feature を有効にしてビルドし、`RISC0_DEV_MODE` を
設定せずに実行します。

```bash
pnpm build:zkvm
unset RISC0_DEV_MODE
./zkvm/target/release/host zkvm/test-data/test-fixture-valid.json
```

`zkvm/` 直下で Cargo を使用する場合は、次のとおりです。

```bash
cd zkvm
cargo build --release -p host --features production
unset RISC0_DEV_MODE
./target/release/host test-data/test-fixture-valid.json
```

このモードは実際の STARK proof を生成するため、完了まで数分以上かかることがあります。

## トラブルシューティング

### `rzup install` が失敗する

- まず `rzup` を RISC Zero `v3.1.0` tag からインストールしたことを確認してください。
- guest Rust には `1.97.0` を指定し、host Rust `1.100.1` と混同しないでください。
- `api.github.com` から `API rate limit exceeded` が返る場合、同じ IP アドレスからの未認証リクエストが上限に達した可能性があります。
  手元では GitHub CLI で `github.com` にログインしてから、失敗したコマンドにだけ `GITHUB_TOKEN` を渡すと、認証済みの利用枠でリリースを取得できます。
  guest Rust の場合は `GITHUB_TOKEN="$(gh auth token --hostname github.com)" rzup install rust 1.97.0` を実行してください。
- それでも失敗する場合は、エラーメッセージの指示に従って再実行してください。

## 参考リンク

- [RISC Zero公式ドキュメント](https://dev.risczero.com/)
- [RISC Zero GitHub](https://github.com/risc0/risc0)
- [リポジトリ内の zkVM README](../../zkvm/README.md)
- [CLI の実行モード](./cli.md#modes)と[実行記録・失敗時の診断](./cli.md#run-evidence-and-failures)
- [ホストのテスト入力と生成物](../../zkvm/README.md#run-the-checked-in-fixtures)
- [レシートの検証とジャーナルのデコード](../../verifier-service/README.md#cli-usage)
- [zkVM 設計・証拠資料](../zkvm/README.md)
