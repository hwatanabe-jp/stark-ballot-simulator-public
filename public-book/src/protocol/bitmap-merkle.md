# ビットマップ Merkle 証明

ゲストは掲示板の各位置について、票の提示と計上の有無を記録します。現行の method 15 は **1票の状態を1枚の葉にする**方式です。64票なら、計上用と提示用のそれぞれのツリーに64枚の葉があります。

掲示板のツリーは投票コミットメントを認証します。ここで扱う二つのツリーは、その票がゲストに提示され、計上されたかを認証します。

## 提示・計上状態の定義

`seenBitmap[i]` は範囲内の位置 `i` が提示されたこと、`includedBitmap[i]` はその位置の票を有効と認めて計上したことを表します。

| `seen[i]` | `included[i]` | 意味                                       |
| --------- | ------------- | ------------------------------------------ |
| 1         | 1             | 提示され、集計に含まれた                   |
| 1         | 0             | 提示されたが、検査に通らず計上されなかった |
| 0         | 0             | ゲストへ提示されなかった                   |
| 0         | 1             | 正しいゲスト出力では成立しない組           |

S1では自票が入力から外れ、自票の両方の状態が0になります。S2は表示の得票数だけを変えるため、ゲストに渡す票と証明は正しいままです。表示の改変は得票数照合で検出します。

## 個票の葉と非公開乱数

0か1をそのままハッシュすると、兄弟のハッシュと二つの候補を照合して他票の状態を推測できます。このため、入力作成時に暗号学的乱数生成器で32バイトの非公開 `bitmapSeed` を生成します。ゲスト、ホスト、サーバーは同じseedから、位置と種類ごとに独立した32バイトのnonceを導出します。

```text
kindByte = 0 (included) または 1 (seen)
address = kindByte || uint32LE(voteIndex)
nonce = HMAC-SHA256(bitmapSeed, UTF-8("stark-ballot:bitmap-nonce") || address)
payload = UTF-8("stark-ballot:bitmap-status") || address || valueByte || nonce
LeafHash = SHA-256(0x00 || UTF-8("stark-ballot:leaf|v1") || payload)
NodeHash(left, right) = SHA-256(0x01 || left || right)
```

`valueByte` は0または1です。nonce導出は [HMACの定義](https://www.rfc-editor.org/rfc/rfc2104)に従います。seedは投票の選択肢や投票コミットメント用乱数とは別の非公開入力で、公開入力とジャーナルの対象外です。入力コミットメントは公開入力の正規化列を拘束し、個票の状態とnonceは各ビットマップルートに拘束されます。

葉を位置順に並べ、隣同士のハッシュをまとめます。奇数個で最後に余ったノードは次の段へ持ち上げます。64票では証明パスは6個の兄弟ハッシュです。1票の場合だけパスは空です。

計上用と提示用は種類を分けてハッシュするため、全票が正しく計上された場合も、二つのルートが一致することは条件にしません。件数の整合性や `included ⊆ seen` は、ゲストの検査で保証する条件です。

## Merkle 証明の生成と検証

`GET /api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex` は、自票の次の証明材料を返します。

| `data` のフィールド | 内容                                           |
| ------------------- | ---------------------------------------------- |
| `leaf.value`        | 対象の1票の状態を表す真偽値                    |
| `leaf.nonce`        | 対象の葉だけを開く32バイトのnonce、16進数表記  |
| `auditPath`         | 兄弟ハッシュとその `left` / `right` 位置の配列 |

応答は `{ data, meta: { requestId } }` 形式です。セッションの capability が必要で、要求できる位置は自票だけです。応答に含まれるnonceは、対象の葉のものだけです。ビットマップを利用できない集計に対する応答などの条件は、[エンドポイント一覧](../api/endpoints.md#get-apisessionssessionidfinalizationscurrentbitmap-proofskindvoteindex)に示します。

検証者は、ジャーナルのルートと `treeSize` を使います。

1. `0 <= voteIndex < treeSize` と正の整数 `treeSize` を確認します。
2. `leafIndex = voteIndex`、`leafCount = treeSize` として、パスの長さと左右の並びを導出します。
3. 状態が真偽値、nonceと兄弟ハッシュが32バイトであることを確認します。
4. 要求した種類と位置、取得した状態とnonceから葉をハッシュし、パスをたどってルートを再計算します。
5. 対象のルートに一致した場合だけ、その状態を採用します。

位置や種類も葉に含むため、別の票や別種類の証明への差し替えは失敗します。ルートをゲストの計算結果として信頼するには、期待ImageIDに対するレシート検証も必要です。

未提示と無効の区別には、`included=false` に加えて、検証できた `seen` 証明を使います。証拠不足や不一致の場合は `unknown_excluded` として扱います。

## 保存と公開の境界

ホストは入力から正確な状態を再構成し、ゲストのルートと一致した場合に非公開の補助ファイル（`*-bitmap.json` と `*-seen-bitmap.json`）を出力します。後続の処理が保存する `included-bitmap.json` と `seen-bitmap.json` は、それぞれの状態配列、ルート、`treeSize`、非公開seedを持ちます。

サーバーは保存・復元時に形式、長さ、seedを使ったルート計算、ジャーナルとの一致を検査し、すべてに合格したデータだけを採用します。データはセッションと `finalizationId` ごとに分離し、成功した集計と同じ保存処理で採用します。

seedを含む非公開入力と補助ファイルは、公開ZIPと個票証明の応答の対象外です（[公開範囲](../verification/public-boundary.md)）。

## プライバシーの範囲と検査

1票の証明が直接開示するのは、その位置の状態とnonceです。他票は兄弟ハッシュとして現れ、その状態の照合にはその票のnonceが必要です。計上用と提示用でnonceを分け、二つの証明の兄弟ハッシュを比較することによる状態の識別も防ぎます。

合計件数と公開入力の票インデックスは公開されます。公開入力からは、どの位置をゲストへ提示したかが分かります。たとえば、全票計上という結果は、それだけで全位置の計上状態を示します。運営者に対する秘匿の範囲は[はじめに](../introduction.md#デモの構成と制約)に示します。

[Property-based Testing](../quality/property-based-testing.md)では、状態の反転、種類の取り違え、隣の票の葉への差し替えを検出し、隣り合う票のnonceが異なることを確認します。nonce、期待ルート、証明パスをそれぞれ変更すると検証が失敗することは、固定ケースで確認します。

TypeScriptとRustの共通ベクトルでnonce・葉・ルート・証明を照合します。[Leanの個票モデル](../quality/lean-formalization.md)で葉数・位置の対応、葉ハッシュ前のバイト列の拘束、生成した証明パスのルート再構成を証明し、Leanが算出したnonce・葉ハッシュ・ルート・証明パスもTypeScriptとRustに照合します。これらが対象にするのはバイト列の拘束と証明パスの対応で、HMACとシステム全体の秘匿性は形式証明の対象外です。

<!-- source: packages/zkvm-contract/src/zkvm/bitmap-core.ts, packages/verification/src/merkle/bitmap-merkle-tree.ts, apps/api/src/server/api/handlers/bitmapProof.ts, zkvm/contract-core/src/bitmap.rs -->
