# プロパティベーステスト

Property-based Testing（PBT）は入力を多数生成し、すべての入力で成り立つと期待する性質を実装に対して試す方法です。TypeScript には `fast-check`、Rust には `proptest` を使います。失敗が見つかると、原因を追いやすい小さな入力へ縮めます。

Merkle ツリーでは、ある段のノード数が奇数なら、末尾のノードを次の段にそのまま持ち上げます。64 票で包含証明が通っても、63 票や 65 票で正しく動くとは限りません。

## 入力コミットメントの順序不変性

[入力コミットメント](../protocol/input-commitment.md) は、同じ票の集合なら入力順を変えても同じ値になる設計です。PBT では票を生成して並べ替え、元の入力と計算結果を比較します。

正常な票だけでは、同じインデックスを持つ異常なレコードの並び方を確かめられません。そのため重複インデックスも生成し、追加の比較規則によって順序が一定になるかを試します。各入力について、選挙 ID、掲示板ルート、木のサイズ、予定票数、票の位置、コミットメント、Merkle パスを一項目ずつ変更し、そのたびに元のハッシュと異なることを確認します。

このテストは実装の並べ替えやバイト列化の誤りを探します。SHA-256 の衝突困難性を証明するものではありません。

## 個票ビットマップ証明

各票が独立した葉を持ちます。ランダムな状態配列、seed、位置、種類から作った証明が元の状態を認証し、値の反転と計上用・提示用の取り違えを拒否することを確かめます。複数の票がある場合は、隣の票とnonceが異なること、およびその葉への差し替えを拒否することも確認します。

固定ケースでは1、2、3、7、8、9、31、32、33、63、64、65、255、256、257、511、512、513、1025葉の形状を検査します。空の配列に個票証明は存在せず、64票では6段のパスになります。nonce、期待ルート、証明パスをそれぞれ変更した場合の拒否に加え、奇数の葉数、範囲外の位置、短すぎるパス、不正なハッシュも検査します。

## 検査する性質と実装

| 対象               | 主な性質                                                                                     | TypeScript のテストファイル                                            |
| ------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 掲示板             | 生成した包含証明が通り、葉・ルート・位置・パスの改ざんを拒否する。追記前後の整合性証明が通る | `packages/merkle/src/rfc6962-merkle-tree.property.test.ts`             |
| ビットマップ       | 個票の状態を認証し、値の反転、隣の票の葉への差し替え、種類の取り違えを拒否する               | `packages/verification/src/merkle/bitmap-merkle-tree.property.test.ts` |
| 入力コミットメント | 同じ票の並べ替えで値が変わらず、結び付けるフィールドの変更を検出する                         | `packages/zkvm-contract/src/zkvm/input-commitment.property.test.ts`    |
| ジャーナルの票数   | レコード数と掲示板上の位置数を、それぞれ矛盾なく分解できる                                   | `packages/node-adapters/src/zkvm/journal-invariants.property.test.ts`  |

ジャーナルでは、次の式と「採用済みの位置は提示済みでもある」という関係を検査します。

```text
totalVotes = validVotes + rejectedRecords
invalidVotes = rejectedRecords
seenIndicesCount = validVotes + invalidPresentedSlots
validVotes + invalidPresentedSlots + missingSlots = treeSize
excludedSlots = missingSlots + invalidPresentedSlots
```

Rust 側の `zkvm/methods/guest/src/property_tests.rs` でも、入力の並べ替え、Merkle 証明、ビットマップ、ゲストの集計数と重複処理を検査します。包含証明では、独立に作ったパスからルートを再構成し、同じケースでルートの改変を拒否することも調べます。葉が一つなら葉を、複数なら兄弟ハッシュを改変して拒否を確認します。ビットマップのルートも比較用の実装と照合します。

## 生成テストの範囲と形式証明

PBT が確認できるのは、生成器が作り、実際に実行したケースです。実行時間を増やしても、生成器が作らない種類の入力は試せません。

すべてのモデル入力について同じ性質が成り立つことを示す場合は、[Lean による形式化](lean-formalization.md)を使います。入力コミットメントやビットマップなど、対応する生成テストケースを持つモデルでは、そのケースを介して実装との対応も確かめます。

<!-- source: packages/merkle/src/rfc6962-merkle-tree.property.test.ts, packages/verification/src/merkle/bitmap-merkle-tree.property.test.ts, packages/verification/src/merkle/bitmap-merkle-tree.test.ts, packages/zkvm-contract/src/zkvm/input-commitment.property.test.ts, packages/node-adapters/src/zkvm/journal-invariants.property.test.ts, zkvm/methods/guest/src/property_tests.rs, docs/formal/README.md -->
