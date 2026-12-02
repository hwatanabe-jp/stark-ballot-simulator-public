# Verified の表示条件

Verified は、必要な確認がすべて完了し、結果が矛盾なく揃った場合だけ表示します。STARK レシートの検証成功は、その条件の一つです。たとえば、投票時にブラウザへ保存したデータがない場合は投票意図の照合が未実行になり、別の一票が除外されている場合は集計の完全性が失敗になるため、どちらも Verified の条件を満たしません。

## 最終判定の種類

| 表示                          | 意味                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| **Verified**（緑）            | 必須確認がすべて成功し、補助確認にも不足・失敗がなく、本番用 STARK 証明で裏付けられている |
| **Verification Failed**（赤） | 証明、投票記録、集計の完全性、表示値などに失敗や不一致を検出した                          |
| **Warning**（黄）             | 必要な証拠が不足している、または補助確認に制限がある                                      |
| **Demo Only**（黄）           | 必須条件は満たすが、開発モードのフェイクレシートを使っている                              |

Warning は未確認や制限を、Verification Failed はチェックの失敗を伝えます。検証の進行中は、最終ラベルの代わりに進行状況を表示します。

### 必須確認と補助確認

[チェック一覧](checks-catalog.md)の `required` は必須確認です。Verified には、既知の必須チェックがすべて存在し、すべて `success` であることが必要です。

`optional` は補助確認です。補助確認の失敗や未実行は、下表でより優先される条件に当たらない場合に、`verified_with_limitations`（Warning）になります。たとえば、STH ソースが未設定なら、そのチェックは未実行の補助確認です。STH ソースを設定した場合は必須になり、取得と照合の成功が必要です。補助確認でも、`pending` / `running` が残る間は最終ラベルの表示を待ちます。

チェックが空、または未知のチェックだけの場合は、集約結果を作りません。既知と未知のチェックが混在する場合は、失敗や進行中の判定がなければ証拠不足とします。API から受け取るリソースは、定義外・重複・不正なチェック構成を受け取り時に拒否します。

### ステータスの判定順序

チェック結果を集約して判定理由を選び、証拠と表示準備の状態を含めてラベルの表示可否を決めます。Verified の表示には、集約値の `summary` が `fully_verified` であることに加えて、次節の表示条件が必要です。

複数の状態が同時に現れたとき、集約は次の順で理由を選びます。

| 優先順 | 条件                                                                                                                  | 集約結果                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1      | 必須チェックが `pending` / `running`                                                                                  | `in_progress`                                                                                                                   |
| 2      | 証明の検証に失敗                                                                                                      | `proof_verification_failed`                                                                                                     |
| 3      | 集計の完全性に失敗                                                                                                    | 自票の包含チェックが `failed` なら `user_vote_excluded`、`success` なら `votes_excluded`、それ以外なら `votes_excluded_unknown` |
| 4      | Recorded の必須チェックに失敗                                                                                         | `recorded_integrity_failed`                                                                                                     |
| 5      | 表示集計が不一致で、証明・完全性・自票包含・入力整合性・Recorded の必要条件が成功し、必須証拠不足や未知チェックもない | `published_tally_mismatch`                                                                                                      |
| 6      | Counted の必須チェックに失敗                                                                                          | `counted_integrity_failed`                                                                                                      |
| 7      | Cast の必須チェックに失敗                                                                                             | `cast_integrity_failed`                                                                                                         |
| 8      | 必須チェックの未実行・欠落、必要な役割の不足、未知チェックの混在                                                      | `missing_evidence`                                                                                                              |
| 9      | 開発モードまたは `demo` の証拠がある                                                                                  | `demo_only`                                                                                                                     |
| 10     | 補助チェックが失敗または未実行                                                                                        | `verified_with_limitations`                                                                                                     |
| 11     | 以上のどれにも当たらない                                                                                              | `fully_verified`                                                                                                                |

### 画面へ表示する条件

API とブラウザは共通の `deriveVerificationPresentationPolicy` を使います。ブラウザは Cast を手元で再計算し、保存した投票の記録を投票レシートと比較したあと、この規則を適用します。

最終ラベルは、検証開始済み、段階表示の完了、全チェックの `pending` / `running` の解消を待って表示します。表示内容は、明示的な実行失敗を最優先にします。タイムアウトや検証シーケンスの失敗も、明示的な実行失敗です。次に、集約結果が失敗ならその理由を、失敗でなければ証拠から分かる重大な失敗を選びます。どちらにも当たらない場合は、上表の集約結果、進行中の警告の順に選びます。

票の除外は、集約結果に加えて数値からも確認します。`missingSlots`、`invalidPresentedSlots`、`excludedSlots` のいずれかが正数、不正な数値、または三値の関係が矛盾する場合は、重大な失敗とします。整合性証明、完全性、期待票数、選挙マニフェスト、締切ステートメント、STARK レシートの失敗と、設定済み STH の失敗もこの経路で確認します。Image ID とレシートの失敗は、明示的な証明失敗としても扱います。

したがって、Verified の表示には、`summary = fully_verified` に加えて、四段階すべての成功、本番用の証拠、失敗信号がないこと、表示準備の完了が必要です。

### 公開 API 応答の整合性

API 応答の成功フラグも検査対象です。チェック定義と状態、段階の状態、投票者の証拠、レポート、付属ジャーナル、改ざん情報が互いに矛盾しないことを確認し、同じ規則で表示条件を再評価します。

検証 GET の応答は、Cast の 4 チェックが `not_run` であることを要求されるため、それ自体は Verified の条件を満たしません。応答の検査は、防御として、Verified を主張するリソースに次の事実を要求します。

- シナリオは S0、STARK は本番用の `success`、改ざん検出はなく、改ざん数はゼロ。
- 投票者の証拠が利用でき、票の ID、コミットメント、投票時の位置とツリーサイズが集計側の値と整合する。
- `missingSlots = invalidPresentedSlots = rejectedRecords = excludedSlots = 0`。
- `seenIndicesCount = treeSize = totalExpected` で、提示用（seen）と計上用（included）の両方のビットマップルートがある。葉に種類を含めるため、ルートどうしの一致は条件にしない。
- 表示集計と検証済み集計が候補ごとに一致し、その合計も `totalExpected` と一致する。
- 必須チェック、四段階、表示条件と準備状態が整合する。

レポートがある場合は、その状態、期待 Image ID、レシートの Image ID も照合します。Image ID の確認は、STARK の `success` とは別の必須チェックです。

`rejectedRecords` は除外スロット数とは別の値で、成功条件ではどちらもゼロを要求します（[スロットとレコードの違い](../zkvm/guest-program.md#スロット--レコード分離モデル)）。

## STARK 検証のゲーティング

STARK の検証状態に応じて、ジャーナルを使うチェックを待機させます。これを実装では `zkGate` と呼びます。

| STARK の状態 | 依存するチェックの扱い         |
| ------------ | ------------------------------ |
| `not_run`    | `not_run`                      |
| `running`    | `pending`                      |
| `failed`     | `failed`                       |
| `success`    | 証拠を使って通常どおり評価する |

公開入力の形式と二つの重複確認は、STARK の状態に関係なく評価します。除外や異常なカウントがすでに見えている場合、完全性のチェックは STARK の完了前でも `failed` になります。画面は、待機が終わってから四段階をまとめて表示します。対象のチェック ID と例外は [チェック一覧](checks-catalog.md#stark-結果への依存)にまとめています。

開発用の `dev_mode` は、core evaluator で明示的に許可された場合に `success`、それ以外は `not_run` に正規化して扱います。GET の表示用組み立てでは、許可されない開発モードは `failed` として扱います。許可した場合も証拠の種別は開発用（`demo`）のままで、必須条件をすべて満たしたときの最終表示は Demo Only です。

## ステップとチェックの対応関係

四つのステップは、それぞれに属する必須チェックから状態を導きます。Cast は 4 件、Counted は 10 件、STARK は 2 件です。Recorded は包含・位置・整合性の 3 件が基本で、STH ソースの設定時は STH も加わります。包含と整合性から派生する二つの補助チェックは、ステップの判定の対象外です。画面の見出しのアイコンと件数は、補助チェックを含む全行から作ります。たとえば、STH ソースが未設定の Recorded は、判定は成功でも、見出しの件数は 5/6 です。

集約の優先順は `failed`、`running`、`pending`、全件成功の `success`、それ以外の `not_run` です。検証完了後に個別のチェックを選択すると、そのチェックの `inputs` に対応する証拠のうち、表示可能なものを強調します。

検証 GET が返すステップの状態は、共通の表示規則が必須チェックから導いた値です。Cast はサーバー応答では `not_run` で、ブラウザがローカルの結果を反映します。

## 不変条件のまとめ

Verified に必要なのは、完全な必須チェック集合、その成功、除外のない整合した集計、本番用の証明、そして表示準備の完了です。不足、不正な形式、未知のデータ、開発用の証拠は、どれも成功として数えません。

この表示規則は [テスト](../quality/unit-integration-e2e.md)と [Lean のモデル・実装対応確認](../quality/lean-formalization.md)で継続して検査しています。[改ざんシナリオ](../tamper/scenarios.md)では、何を変えるとこの条件を満たさなくなるかを実際の証拠で示します。

<!-- source: apps/api/src/server/api/handlers/verify.ts, apps/web/src/routes/verify/page.tsx, apps/web/src/routes/verify/hooks/useVerificationData.ts, apps/web/src/routes/verify/lib/verification-presentation.ts, packages/api-contract/src/schemas/verification.ts, packages/verification/src/verification/verification-presentation-policy.ts, packages/verification/src/verification/verification-summary.ts, packages/verification/src/verification/verification-checks.ts, packages/verification/src/verification/fail-closed-status.ts, packages/verification/src/verification/engine/evaluate-checks.ts, packages/verification/src/verification/engine/derive-stages.ts, packages/zkvm-contract/src/zkvm/journal-guards.ts, packages/zkvm-contract/src/zkvm/public-journal.ts, apps/web/src/components/verification/UnifiedVerificationCard.tsx -->
