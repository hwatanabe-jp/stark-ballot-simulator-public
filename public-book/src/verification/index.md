# 検証モデルと判定条件

検証画面は、投票、掲示板、集計、STARK のチェック結果と実行状態から判定を表示します。Verified には、四段階の必須チェックすべての成功が必要です。STARK 検証の実行中は、その結果に依存するチェックの多くが待機になり、画面は完了を待って最終判定を表示します。

チェックは 22 個あります。ブラウザは投票内容の照合を行い、サーバーは掲示板・集計・STARK の検証結果を報告します。最終判定は、両方の結果に共通の規則を適用して決めます。表示は、成功、失敗、待機、証拠不足、制限付きなどに分かれます。

この部の各ページは、次の内容を定義します。

- [4 段階検証モデル](four-stage-model.md): 各段階が確認する対象。
- [検証の実行フロー](design-and-flow.md): 検証画面の処理順と、ブラウザとサーバーの分担。
- [Verified の表示条件](gating-logic.md): 最終判定の規則。
- [チェック一覧](checks-catalog.md): 各チェックの ID、属性、判定条件。

<!-- source: packages/verification/src/verification/, apps/api/src/server/api/handlers/verify.ts, apps/api/src/server/api/handlers/verificationRun.ts, apps/api/src/server/api/handlers/verificationObservation.ts, apps/api/src/server/api/handlers/verificationBundles.ts, apps/web/src/routes/verify/, apps/web/src/routes/verify/hooks/useVerificationObservation.ts -->
