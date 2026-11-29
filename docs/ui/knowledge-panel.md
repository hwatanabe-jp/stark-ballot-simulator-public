# 知識パネルの保存と表示

知識パネルは、そのブラウザセッションで取得した値を表示する。snapshot の保存先は
`localStorage` のみ。サーバーには同期しない。[ストア](../../apps/web/src/knowledge/store.ts)が
セッション所有権と通知を、[admission](../../apps/web/src/knowledge/admission.ts) が保存形式を管理する。

## Snapshot の保存、所有権、admission

### 保存 API

- 保存キーは `localStorage` の `stark-ballot-knowledge`。
- API/route projection からの取り込みは `mergeKnowledgeFromApi(apiData, options?)`、型付きの knowledge patch の追加は `saveKnowledgeData(data, options?)` を使う。
- `mergeKnowledgeFromApi()` は入力を正規化し、`omitKeys` を適用した後、store 内部の `saveKnowledgeCandidate()` で admission する。公開 `saveKnowledgeData()` も同じ経路を通す。current shape の検証は `knowledge/admission.ts` の `isCurrentKnowledgeData()` が所有し、store は保存済み snapshot の read と write candidate 全体の両方に同じ validator を使う。
- `undefined` の patch 値は既存値を削除せず無視する。値が実際に変化したキーだけを新規/更新項目として通知し、通知 phase は最初の変更キーから導出する。

### セッション所有権と複数タブ

- knowledge write は、明示された `sessionId`、`expectedSessionId`、または active session に束縛される。
- 既存 snapshot と異なる新しい `sessionId` を受け入れる場合、以前の knowledge を引き継がず、新しい `sessionId` を基点に作り直す。
- `expectedSessionId` が active session と一致しない場合や、別タブが session を置き換えて現在の tab lock が stale になった場合、read/write は knowledge を返さず、置換後の共有 snapshot を変更しない。
- 表示用の `useKnowledgeItems()` は `useSyncExternalStore` で同一タブの knowledge 更新と、session / knowledge の `storage` event を購読する。snapshot の取得時は通知内容をそのまま表示せず、必ず既存の `getKnowledgeItems()` admission を通して読み直す。同じ内容の snapshot は参照を共有する。`clearKnowledge()` と、対象 snapshot を削除した `clearKnowledgeForSession()`、bot 項目を削除した `clearBotKnowledge()` は削除後に購読者へ通知し、描画済みの値も消す。
- `KnowledgeItem` は key に対応する値の型を保持する判別 union で、公開する項目配列と内部の値は readonly とする。admission 済みの `KnowledgeData` から項目への投影は `knowledgeItemsFromData()` に集約し、Storybook の型付き fixture でも同じ関数を使う。renderer は項目の key で値を絞り込み、表示箇所ごとの型 cast を行わない。投影は raw API / storage の admission を代替せず、readonly も TypeScript の契約であり、runtime の入力検証や object freeze の代わりではない。
- active session があるのに snapshot に `sessionId` がない場合は、その snapshot を削除する。snapshot の `sessionId` が active session と異なる場合は表示しないが、別セッション所有の共有 snapshot は削除しない。
- 保存済み session 自体が current session shape に適合しない場合、session admission が session、knowledge、tab lock をまとめて破棄する。
- read は session admission を先に完了してから knowledge snapshot を読む。不正・期限切れ session を破棄した最初の read から旧値を返さない。session admission に伴う削除の `storage` 通知は microtask へ遅延させ、読み取り中の購読者への再入を避ける。

### Read/write の fail-closed validation

- 保存済み snapshot は、現在の `KnowledgeData` のキーと値 shape にそのまま適合する場合だけ読み込む。storage schema version marker や read-time migration は使わない。
- malformed JSON、未知キー、retired key、`null`、または不正な current key value を含む、現在の tab が所有する snapshot は、部分修復せず snapshot 全体を拒否して削除する。
- `missingIndices`、`invalidIndices`、`countedIndices`、`excludedCount`、`s3BundleUrl`、`s3BundleExpiresAt`、`proofMode` はすべて current key ではない。保存済みデータから個別削除して再利用することはない。
- write は既存値と patch を合わせた candidate 全体を検証してから永続化する。candidate が不正なら、その値は永続化せず、更新項目の timestamp 登録や listener 通知も行わない。session 所有権の切替や不正な保存済み snapshot の破棄は、candidate の検証前に行う。
- `mergeKnowledgeFromApi()` の未知の入力フィールドは normalizer が無視する。一方、正規化後の current key に不正な値がある場合は candidate write 全体が失敗する。

主な value admission は次のとおり。

- count/index/timestamp は非負の safe integer。
- `tally.counts` は `A`〜`E` の完全な exact-key object で、各値は非負の safe integer。
- choice、scenario、bundle status、verification step ID/status は現在の closed vocabulary のみ。
- inclusion proof は `leafIndex`、`treeSize`、`merklePath`、`bulletinRootAtCast` だけを持つ canonical RFC 6962 proof。index/tree の範囲と 32-byte hex node/root も検証する。
- verification step、vote receipt、receipt publication、verification report summary は、[型定義](../../apps/web/src/knowledge/types.ts) に対応する exact shape だけを受け入れる。

### リセットと通信の中断

ヘッダーまたは結果画面でやり直すと、セッションと知識を消去し、検証タブを `my` に戻してホームへ移る。
ホームに入った時も知識と検証タブをリセットする。法務ページではヘッダーのリセットを表示しない。
セッションの期限切れや admission の失敗でも知識を消去する。

画面を離れるとセッション作成、投票送信、集計開始、結果取得の通信を中断する。
既存セッションへの操作では await 後にも identity を照合し、中断・置換前の応答を保存や遷移に使わない。
Bot 進捗の poll は前回の取得が終わってから実行する。

## API resource の取り込み

API resource をブラウザ用 payload に投影し、knowledge store の shape に正規化してから保存する。取り込みは次の順序で行う。

1. route-specific projection が API resource を検証し、ブラウザ用の current payload に投影する。
   - succeeded finalization resource は `projectFinalizationResourceToClientSnapshot()` / `resolveCanonicalFinalizationPayload()` により `ClientFinalizationSnapshot` になる。
   - available verification resource は `projectVerificationResource()` により flat な `VerificationPayload` になる。ここで `verification.steps`、`verifierResult.report`、`journal.representation = "included"` の `journal.value` を、それぞれ `verificationSteps`、`verificationReport`、raw `journal` に投影する。
2. `mergeKnowledgeFromApi()` 内の `normalizeKnowledgeData()` が projected payload の正規フィールドを knowledge key に写す。返値の `KnowledgeCandidate` は値がまだ `unknown` の候補であり、型付きの保存 API へ直接渡す値ではない。`omitKeys` 適用後、store 内部で candidate 全体を admission してから保存・通知する。

`normalizeKnowledgeData()` が受け取るのは、route-specific projection を終えた payload である。raw finalization/verification resource を直接渡して nested API resource envelope の解析に使うことはできない。

正規フィールドと構造値の投影は [normalizer](../../apps/web/src/knowledge/normalizer.ts) と
[型定義](../../apps/web/src/knowledge/types.ts) を参照。受領データの `castAtMs` は保存時に
`timestamp` となる。レポートは状態・処理時間・エラーの要約だけを保存する。

## 検証開始と evidence の公開

`VERIFICATION_GATED_KEYS`（`user.voteReceipt`、`user.merklePath`）は検証開始前に保存・表示しない。
集計成功、結果の再取得、検証 resource の初期取り込みでも除外する。
[検証シーケンス](../verification/README.md#検証-check-と-verdict-authority) が STARK の開始・poll を終え、
開始時の session identity と継続権限を再確認してから、取得済みの最新 evidence を同じ session に保存する。
画面離脱、session 置換、権限失効後の応答からは公開しない。

bundle の初期状態は `not_downloaded`。結果の再取得では `downloaded` を維持し、
bundle と、候補がある場合は protected report の認証付き取得がともに成功したときだけ完了にする。
`/verify` のパネルは、その訪問中に取得が完了した bundle に `downloaded` を表示する。
URL や有効期限は保存しない。

## ルート別の可視性

| route                                | 表示対象                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `/`                                  | 非表示                                                                                    |
| `/vote`                              | session + vote                                                                            |
| `/aggregate`                         | session + vote                                                                            |
| `/result`                            | session + vote + result + public                                                          |
| `/verify` とその subpath             | `VERIFY_MY_KNOWLEDGE_KEYS`。dormant bot view の filter 定義は `VERIFY_BOT_KNOWLEDGE_KEYS` |
| `/privacy` / `/terms` とその subpath | 非表示                                                                                    |
| その他                               | 全 group                                                                                  |

画面ごとのキーは [visibility.ts](../../apps/web/src/knowledge/visibility.ts) で定義する。
個別の bot opening の取得・検証フローは接続していない。`botVotesStatus` は bot 投票生成の進捗である。
公開グループは最後に置き、空のグループは省く。パネルと行直下の evidence は同じ
`selectKnowledgeItems()` を通し、非表示キーと `tally.tamperedCount` を除く。
シナリオによる発表結果の改ざん件数を投票の除外数として表示しない。

初期状態は session グループを開く。個々のグループの開閉と一括展開に対応し、
選択した check に対応する既存値があれば、そのグループを開く。行直下には check の
inputs と route で許可されたキーの積集合から、admission 済みの値だけを表示する。
自動スクロールや時間による選択解除は行わない。ボタンは `aria-expanded` と
`aria-controls` で状態を伝え、フォーカスを維持する。パネル全体に `aria-live` は付けない。
Storybook fixture は実ストアを購読せず、実ストアへ切り替える最初の描画から現在値を読む。

ハッシュは全文を選択・コピーできる。受領データは掲示板 index、包含証明は index と tree size、
receipt publication は受領ハッシュを表示する。表示配置は [UI デザイン仕様](./design-spec-transparent-trust.md) を参照。
