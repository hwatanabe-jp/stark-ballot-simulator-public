# セッションの保存と継続

ブラウザとサーバーは、投票、集計、検証を継続するための状態を保存します。再読み込み時の情報の消失や、別タブで作ったセッションとの混同を防ぐため、保存状態とセッションの識別情報を確認します。

## ブラウザとサーバーの保存内容

| 保存先                                       | 内容                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `localStorage` の `starkBallotSession`       | セッション ID と鍵、投票時の情報とレシート、画面の進行段階、期限、集計結果 |
| `sessionStorage` の `starkBallotSessionLock` | そのタブが操作しているセッションの識別情報                                 |
| サーバーの保存実装                           | 投票、掲示板、集計状態・結果、検証結果、検証画面からの観測記録             |

ブラウザとサーバーの対応は、URL の `sessionId` と `X-Session-Capability` で確認します。集計・検証のデータでは `finalizationId` も照合します。

保存されたブラウザの値は、読み取るたびに `admitStoredSessionData()` で検査します。対象は、識別情報、期限、進行段階、投票の秘密情報とレシートの組、集計結果です。未知のフィールド、必要な組の欠落、段階と集計状態の矛盾があれば拒否します。

保存されたセッションの値が不正な場合は、`starkBallotSession`、`stark-ballot-knowledge`、`starkBallotSessionLock` を消去し、新しいセッションからやり直します。タブのロックだけが不正な場合は、そのロックだけを消去し、次の読み取りで有効なセッションに結び直します。不正な内容の書き込みは、保存せずにエラーにします。保存済みの値は、そのまま残ります。

## 投票から検証へ進む条件

ブラウザの進行段階は次の三つです。集計の `pending` や `succeeded` とは別に、画面を継続するために保存します。

| 段階         | 保存するタイミング                                     | クライアント側の期限 |
| ------------ | ------------------------------------------------------ | -------------------- |
| `voting`     | セッション作成成功時                                   | 30 分                |
| `finalizing` | 非同期集計の `pending` または `running` を確認したとき | 30 分                |
| `verifying`  | 検査済みの集計結果 `finalizeResult` を保存したとき     | 24 時間              |

Result から Verify へ進むときは、検証を要求した時刻 `verificationRequestedAt` を保存し、必要なら STARK 検証を先に開始します。Verify は次の条件で継続を判断します。

1. 検査を通った `finalizeResult` が保存されていることが前提で、なければ停止する。
2. `verificationRequestedAt` もあれば継続する。
3. `verificationRequestedAt` がない場合は、サーバーの STARK 検証が `not_run` 以外なら継続し、`not_run` なら停止する。

どの場合も、検証の開始には、検査を通ったサーバーの応答が必要です。

ここで受け入れる `finalizeResult` は、現行のデータ形式と整合条件を満たす集計結果です。`verifying` 段階では必須であり、要求時刻は非負の整数だけを許します。

## 投票の応答を受け取れなかった場合

送信前に選択・乱数・コミットメントの組を保存します。応答が不明な間は、
再試行と再読み込みでも同じ組を使います。同じ内容の再送でサーバーに残る票のレシートを回収し、
不足するボット票の保存を完了させます。Turnstile が必要な環境では、再試行用のトークンを改めて取得します。

再送では、サーバーは保存済みの票 ID と投票時刻をそのまま返します。異なる内容の再投票と、集計開始後の票の追記は拒否します。
DynamoDB の競合再試行でも保存時の票数上限を検査するため、同時にボット補完が走っても、ボット票は63票で止まります。

## 再読み込みと別タブ

同じオリジンのタブは `localStorage` を共有します。片方で新しいセッションを作ると、もう片方の画面に残る情報と保存値が食い違う可能性があります。タブごとのロックを比較し、古いセッションを見ている aggregate、result、verify、bot progress の画面は進行を止めます。

サーバーは、保存済みの票と異なる内容の再投票には `ALREADY_VOTED` を返します。集計完了後の再集計の要求には、同期処理では `SESSION_ALREADY_FINALIZED` を、非同期処理では既存の集計結果を `202` で返します。

クライアントの期限は、保存や活動時刻の更新でその段階に応じて延長します。Verify では 60 秒ごとにローカルの活動時刻を更新します。この更新はブラウザ内で完結し、サーバーの期限は変わりません。期限切れを検出すると `clearSession()` で保存状態を消去します。

## サーバーの保存形式

サーバーは、セッションの識別情報、投票、集計、検証結果などを別々の記録として保存します。

| 記録                       | 内容                                                          |
| -------------------------- | ------------------------------------------------------------- |
| `SessionIdentityRecord`    | セッション・選挙・ログの ID、選挙設定とそのハッシュ、作成時刻 |
| `SessionVotingRecord`      | 票、追記式の掲示板、ルート履歴、参加状況、活動時刻            |
| `FinalizationRecord`       | シナリオ、集計状態、成功した場合の集計結果                    |
| `VerificationResultRecord` | 同じ集計 ID に結び付いた検証結果                              |
| verification observation   | ブラウザが表示した Cast チェックの観測                        |
| AWS の保存・配送情報       | S3 のキーとアップロード時刻、Step Functions などの実行情報    |

読み出す際は、必要な記録を `SessionReadModel` にまとめます。この合成結果は読み出し専用で、保存の形式には使いません。必要な記録の欠落や内部の集計 ID の不一致は、エラーとして扱います。

集計の状態は `pending`、`running`、`succeeded`、`failed`、`timeout` です。現在の状態と操作から、更新するか、同じ操作の再送か、古い操作として拒否するかを application 層で決めます。File の保存実装はロック、DynamoDB は条件付きトランザクションで、その判断を反映します。メモリ上の Mock は、同期的な更新で反映します。

## 検証画面からの観測を保存する

ブラウザが Cast チェックの観測を送ると（[送る条件と内容](../verification/design-and-flow.md#判定後に記録する観測)）、サーバーは最初の観測を `finalizationId`、内容の `fingerprint`、`observedAt` で記録します。同じ集計と同じ内容の再送は受け入れ、集計や内容が競合する送信は拒否します。

この記録は、利用者にどの状態が見えたかの調査と、観測イベントの重複の防止に使います。送信や保存の失敗は、証明、集計結果、検証結果、画面の判定に影響しません。

## 保存期間とセッション数の制限

クライアントの期限と、サーバーにデータが残る期間は、別々に決まります。

| 保存実装                                    | 期限の扱い                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| `MockSessionStore` / `FileMockSessionStore` | `getActiveSessionCount()` の際、最終活動から 5 分を超えたセッションを掃除する |
| `DynamoSessionStore`                        | 設定値から DynamoDB の TTL 属性を保存する                                     |

DynamoDB では、作成時に `SESSION_LIVE_TTL_SECONDS` を使います。その後の投票や活動では、識別情報、投票状態、各票の期限を「現在の期限」と「現在時刻に live TTL を加えた値」の大きい方に揃え、条件付きトランザクションで更新します。更新は、対象の記録すべてに同時に適用します。

集計状態を更新するときは、セッションの記録の期限を、`VERIFICATION_ARTIFACT_TTL_SECONDS` による期限、現在時刻に live TTL を加えた値、現在の期限のうち、最も遅いものにそろえます。この期限は、後の活動でも短くなりません。検証結果、観測、保存・配送情報にも、この証拠用の TTL を使います。

一方、セッション作成上限の判定では、最終活動から 5 分以内のセッションを数えます（DynamoDB の削除時刻とは別の基準です）。数えた時点でその数が `MAX_SESSIONS` 以上なら、`POST /api/sessions` は `SESSION_LIMIT_EXCEEDED` を返します。計数と作成は別の操作なので、同時の要求では上限を少し超えて作成される場合があります。

<!-- source: apps/web/src/session/client.ts, apps/web/src/session/types.ts, apps/web/src/session/storage.ts, apps/web/src/session/storageAdmission.ts, apps/web/src/routes/HomePage.tsx, apps/web/src/routes/aggregate/page.tsx, apps/web/src/routes/result/page.tsx, apps/web/src/routes/verify/page.tsx, apps/web/src/routes/verify/hooks/useVerificationObservation.ts, apps/api/src/server/api/handlers/verificationObservation.ts, packages/api-contract/src/routes/inventory.ts, packages/domain/src/types/sessionRecords.ts, packages/domain/src/types/voteStore.ts, packages/domain/src/types/verificationObservation.ts, packages/application/src/session/session-read-model.ts, packages/application/src/finalize/finalization-record.ts, packages/application/src/finalize/finalization-result-store.ts, packages/aws-adapters/src/store/mockSessionStore.ts, packages/aws-adapters/src/store/fileMockSessionStore.ts, packages/aws-adapters/src/store/dynamoSessionStore.ts -->
