# Lean による形式化

Lean 4 では、判定規則や入力コミットメントなどのモデルを対象に性質を証明します。たとえば、判定規則のモデルでは、完全成功と判定した場合に必須チェックがすべて成功していることを、個別のテストケースによらず示します。

生成テストケースを持つモデルは、そのケースを使い、実際に動く TypeScript や Rust との対応も確認します。

## 票数と除外数のモデル

掲示板の各位置は、「有効票として採用された」「提示されたが採用されなかった」「提示されなかった」の三つに分かれます。[ゲストプログラム](../zkvm/guest-program.md) の票数を、Lean では自然数のモデルで表します。

```text
validVotes ≤ seenIndicesCount ≤ treeSize
missingSlots = treeSize - seenIndicesCount
invalidPresentedSlots = seenIndicesCount - validVotes
excludedSlots = missingSlots + invalidPresentedSlots
```

この関係から、`excludedSlots = 0` なら、すべての位置が提示されて採用されており、`validVotes = seenIndicesCount = treeSize` と示せます。ユーザー票を入力から抜いた S1 では、`missingSlots` が増えて `excludedSlots` が正になります。

ゲストのモデルは票を一件ずつ処理します。範囲外・重複インデックスを拒否し、初めて現れた位置を提示済みにした後、選択肢と、入力として与えられたコミットメントと包含の検査結果（真偽値）を調べ、採用した票を加算します。コミットメントの計算と包含証明の検証そのものは、Rust のゲストが行います。この処理順序の下で、見た位置が重複せず範囲内にあり、採用数が提示位置数を超えないことを証明します。

## 証明している性質

| 領域               | 主張                                                                     | 代表的な定理                                                                              |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| ジャーナル         | 上記の計数関係の下で、除外ゼロなら採用数・提示位置数・全位置数が一致する | `slot_partition_total`、`excluded_zero_implies_no_slot_loss`                              |
| 最終判定           | 完全成功なら必須チェックが成功し、未知のチェックがない                   | `fully_verified_implies_all_required_success`、`fully_verified_implies_no_unknown_checks` |
| 入力コミットメント | 票を並べ替えても、定めた順序で同じ符号化になる                           | `canonical_encoding_permutation_invariant`                                                |
| 個票の Merkle 証明 | 範囲内では指定位置の葉を選び、範囲外では証明を返さない                   | `bitmap_proof_selects_slot`                                                               |
| ゲスト集計         | 票を順に処理しても、候補別集計と採用数の関係が保たれる                   | `processVotes_fold_invariant`、`accepted_votes_count_tally`                               |
| 完全性             | ゲストモデルの除外ゼロから、未提示・不採用位置がないと導ける             | `zero_exclusion_guest_model_complete`                                                     |
| 整数の上限         | 入力上限の下で、各カウンターが Rust の `u32` に収まる                    | `no_overflow_under_guest_bounds`                                                          |

個票のMerkleモデルでは、葉数と票数の一致、各葉が指定された位置の値を持つこと、`u32` 範囲でのアドレスと葉ハッシュ前のバイト列による種類・位置・値・nonceの拘束を証明します。隣接ノードの組合せと奇数ノードの持ち上げは葉の順序を保存し、生成した証明は指定位置の葉を選び、元のルートを再構成します。範囲外の証明要求は拒否されます。

対応する定理は `bitmap_status_leaf_count`、`bitmap_leaf_preimage_binds_fields`、`bitmap_tree_preserves_leaf_order`、`bitmap_proof_reconstructs_root`、`bitmap_proof_selects_slot` です。

整数の証明では、`treeSize` と提示レコード数がそれぞれ 1,000,000 以下であることを仮定します。候補ごとの得票数も 1,000,000 以下になることは、その仮定から導かれる結論です。Rust の集計経路も入力上限を検査し、加算時のオーバーフローを拒否します。

モデルは `formal/StarkBallotFormal/` の `JournalCounts.lean`、`VerificationSummary.lean`、`InputCommitment.lean`、`BitmapMerkle.lean`、`GuestModel.lean` にあります。チェックの型などは `Basic.lean` が定義します。

## 生成テストケースによる実装との照合

下表の六つの契約では、Lean から入力と期待結果の組を生成し、同じ入力を実装に与えて照合します。照合先は契約ごとに決まっており、TypeScript と Rust の両方で振る舞いを比べるのは、入力コミットメントとビットマップです。この照合は、生成したケースの範囲で、モデルの規則と実装の規則の食い違いを検出します。

```mermaid
flowchart TB
  M["生成ケースを持つ Lean のモデル"] --> P["性質の証明"]
  M --> V["入力と期待結果を生成"]
  V --> T["TypeScript と照合<br/>判定・表示・チェック定義・入力コミットメント・ビットマップ"]
  V --> R["Rust と照合<br/>入力コミットメント・ビットマップ・ゲスト"]
```

生成するファイルは次の六つです。保存先は `docs/formal/generated-vectors/` です。

| ファイル                          | 照合先                                               |
| --------------------------------- | ---------------------------------------------------- |
| `verification-summary-cases.json` | TypeScript の最終判定                                |
| `verification-display-cases.json` | TypeScript の共有表示ルール                          |
| `check-definitions.json`          | チェック ID・分類・役割・必須条件                    |
| `input-commitment-cases.json`     | TypeScript と Rust の票の順序・ハッシュ前のバイト列  |
| `bitmap-cases.json`               | TypeScript と Rust の個別葉・nonce・ルート・証明パス |
| `guest-model-cases.json`          | 本番ゲストと処理を共有する Rust の検査経路           |

生成元は `formal/Scripts/EmitTestVectors.lean` です。各ファイルの種類、フィールド、モデル上限と実装定数の一致、内容の SHA-256 を消費側で調べ、壊れたデータや別種のデータを拒否します。保存したファイルが現在の Lean モデルの出力と一致することは、`pnpm formal:verify` が再生成して比較します。内容のハッシュは、自身のハッシュ欄を除き、キー順を再帰的に揃えた空白なし JSON から計算します。

個票モデルから、両種類のnonce、葉ハッシュ前のバイト列、葉ハッシュ、ルート、証明パスを具体的に生成します。64票のケースは64葉・兄弟ハッシュ6個です。個票用のルートと証明は、1票以上のビットマップに対して定義します。ゲストも `treeSize > 0` を要求します。

自票の値とnonce導出が同じなら、他票の値を変えても自票のopeningが変わらないことも示します。この定理の対象は自票のopeningで、兄弟ハッシュを含む応答全体の秘匿性は対象外です。

形式証明と照合が対象にするのは、モデルの性質と、生成ケースでの実装との対応です。HMAC-SHA256の擬似ランダム性、新鮮な秘密seed、SHA-256の衝突耐性、RISC Zero、コンパイラーと実行環境の正しさは、前提として扱います。Rust ゲスト全体と画面描画全体は、形式証明の対象外です。

## 証明・生成物の監査と実行コマンド

`docs/formal/formal-report.json` に主張と前提を、`formal-audit.json` に定理のハッシュ、公理への依存、証明の点検結果、保存した生成ファイル全体のハッシュを記録します。ファイル全体のハッシュと、キー順を揃えて計算する JSON 内容のハッシュは計算対象が異なります。

証明に未完成を許す `sorry` や、手書きのプロジェクト固有公理はありません。定理の依存は `#print axioms` で調べます。監査では、Lean ソースでの `native_decide` の使用と、それが生成する公理への依存をどちらも拒否します。

| コマンド               | 行うこと                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm formal:generate` | 主張・前提を出力し、テストケースを生成・整形してから監査記録を更新                                      |
| `pnpm formal:verify`   | Lean をビルドし、保存済みの報告・テストケース・監査記録の最新性、TypeScript での照合、JSON の整形を確認 |

Rust の生成ケース照合は Rust テストのワークフローで実行します。公開ソースを作る前にも、Lean をビルドして `pnpm formal:verify` を実行します。生成物が古い場合や照合に失敗した場合は、公開処理が止まります。

<!-- source: formal/StarkBallotFormal/*.lean, formal/Scripts/EmitFormalReport.lean, formal/Scripts/EmitTestVectors.lean, formal/README.md, docs/formal/README.md, docs/formal/formal-report.json, docs/formal/formal-audit.json, docs/formal/generated-vectors/, packages/zkvm-contract/src/zkvm/formal-vectors.ts, zkvm/contract-core/src/formal_vector_test_support.rs, zkvm/methods/guest/src/tally.rs, scripts/formal/audit-formal.ts, package.json -->
