# 入力コミットメント

入力コミットメントは、ゲストが処理した入力の公開部分を表すハッシュです。ゲストはこの値をジャーナルの `inputCommitment` に記録します。検証者は `public-input.json` から同じハッシュを計算し、ジャーナルの値と照合します。

たとえば、64 票からユーザー票を除いた 63 票で証明を生成し、公開ファイルには元の 64 票を記録した場合、証明は 63 票の計算について有効ですが、入力コミットメントが一致しないため、この食い違いを検出できます。

## 検証対象と範囲

入力コミットメントは、公開された投票列と証明済み実行の入力が対応するかを検証します。上の例で、公開ファイルも証明に使った 63 票と同じ内容なら、ハッシュは一致します。この場合は、掲示板が 64 スロットなのでゲストの `missingSlots` が 1 になり、完全性のチェックが失敗します。入力の同一性は入力コミットメント、全票の提示は完全性のチェックが確認します。

このハッシュに含める公開部分は、後述のフィールド一覧で定めます。選択肢と乱数の代わりに投票コミットメントを使います。opening の正しさは、ゲストが[レコードごとの検査](../zkvm/guest-program.md#投票の-6-段階検証)で確かめます。早い段階で却下されたレコードの公開フィールドも、このハッシュに含まれます。対象外のフィールドには、形式の検査や、対応するアーティファクトとの照合を行います。

## 正準エンコーディング

公開入力は JSON です。ハッシュは、空白やキーの順で値が変わらないよう、対象フィールドを決まったバイト列へ変換してから計算します。

### バイトレイアウト

```text
input_commitment = SHA-256(
    UTF-8("stark-ballot:input|v1.0") // 23 バイト
    || version                      // u32 LE、固定値 10
    || election_id                  // UUID の 16 バイト
    || bulletin_root                // 32 バイト
    || tree_size                    // u32 LE
    || total_expected               // u32 LE
    || votes_count                  // u32 LE
    || vote_entry ...               // 下記の順序で正準化
)
```

ここでの `version=10` は、ハッシュ入力の形式を示す固定値です。`public-input.json` の `version` フィールドやゲストの `methodVersion` とは別の値です。

### 各投票のエンコーディング

```text
vote_entry =
    index             // u32 LE、4 バイト
    || commitment_len // u16 LE、2 バイト、固定値 32
    || commitment     // 32 バイト
    || path_len       // u16 LE、2 バイト
    || path_nodes     // path_len 個の 32 バイト値
```

`votes_count` は提示されたレコード数です。各レコードの `index` には、配列内の順番ではなく、掲示板上の位置を使います。包含証明のパスノードも含むため、同じコミットメントでも別のパスを提示すればハッシュ入力は変わります。

### フィールド一覧

| 直接束縛するもの | 内容                                                      |
| ---------------- | --------------------------------------------------------- |
| 選挙と掲示板     | `electionId`、`bulletinRoot`、`treeSize`、`totalExpected` |
| 投票列           | 件数と各票の `index`、コミットメント、Merkle パス         |
| 形式の識別       | 固定ドメインタグと固定形式バージョン                      |

### `public-input.json` と公開監査アーティファクトとの関係

入力コミットメントの対象外のフィールドも、公開ファイルを受け取る境界や別のチェックで検証します。

| フィールド            | 別に行う確認                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `schema` / `version`  | 公開入力ファイルの現在の形式に合うことを検査                                               |
| `methodVersion`       | ジャーナルと照合。期待 Image ID の解決には検査済みジャーナルの値を使用                     |
| `electionConfigHash`  | `election-manifest.json`、ジャーナル等を `counted_election_manifest_consistent` で照合     |
| `logId` / `timestamp` | `close-statement.json` と STH ダイジェスト等を `counted_close_statement_consistent` で照合 |

これらのファイルは[公開バンドル](../verification/bundle-structure.md)に同梱されます。表の照合は、入力コミットメントが一致した場合も必要です。

## 正準化規則

### ソート規則

投票レコードは `index` の昇順に並べます。正常入力のインデックスは一意です。重複があった場合も同じバイト列を作れるよう、次にコミットメントのバイト列、さらに Merkle パスのバイト列を辞書順に比較します。パスの共通部分が同じなら短い方を先にします。

この順序は、ハッシュの計算だけに使います。重複レコードの有効性は、ゲストが受け取った順の先着処理で決めます。

### エンディアン規則

整数はすべてリトルエンディアンです。`u16` は 2 バイト、`u32` は 4 バイトを使い、表現できない件数やパス長は拒否します。

### 16 進数正規化

UUID はハイフンを除いた 16 進数から 16 バイトへ変換します。コミットメント、ルート、パスノードは、`0x` があれば除去して 32 バイトへデコードします。文字列の大文字・小文字はデコード後の同じバイトを意味します。

## TypeScript と Rust の同期

サーバーの TypeScript とゲストの Rust は、この同じ並びを独立に計算します。入力順序を入れ替えてもハッシュが変わらない性質は、[Property-based Testing](../quality/property-based-testing.md)と [Lean が出力する入力コミットメントのベクトル](../quality/lean-formalization.md)で確認します。長さと整数の上限での拒否は、TypeScript と Rust の固定ケースのテストで確認します。

アプリの `counted_input_commitment_match` は、サーバーが行う照合の結果です。レシートの検証が終わるまでは `not_run` か `pending` で、検証が失敗した場合は照合の前に `failed` になります（[STARK 結果への依存](../verification/checks-catalog.md#stark-結果への依存)）。`bundle.zip` を入手した第三者は、[ローカル監査](../reproducibility/audit-bundle.md)で同じ対象フィールドの一致を再確認できます。監査は、位置の欠落の検査をこの照合より先に行います。

<!-- source: packages/zkvm-contract/src/zkvm/types.ts:computeInputCommitmentFromPublicInput, packages/verification/src/verification/public-input-contract.ts, zkvm/contract-core/src/encoding.rs, packages/verification/src/verification/verification-checks.ts, packages/verification/src/verification/engine/evaluate-checks.ts, packages/verification/src/verification/verification-bundle.ts -->
