# シナリオとチェック結果の対応

この章は、[各シナリオ](scenarios.md)に対応するチェック結果と最終判定を示します。表は、実 API の検査を通過した証拠が揃い、STARK が成功した時点の結果です。

## 主要チェックの対応（STARK 解決後のサーバー評価）

| チェック                         | S0     | S1     | S2     | S3     | S4     | S5       |
| -------------------------------- | ------ | ------ | ------ | ------ | ------ | -------- |
| `cast_commitment_match`          | 未実行 | 未実行 | 未実行 | 未実行 | 未実行 | 未実行   |
| `counted_tally_consistent`       | 成功   | 成功   | 失敗   | 成功   | 失敗   | 成功     |
| `counted_missing_indices_zero`   | 成功   | 失敗   | 成功   | 失敗   | 成功   | 失敗     |
| `counted_my_vote_included`       | 成功   | 失敗   | 成功   | 成功   | 成功   | 対象依存 |
| `counted_input_commitment_match` | 成功   | 成功   | 成功   | 成功   | 成功   | 成功     |

API の Cast 4 件は常にブラウザの再計算待ちです。表の「未実行」はこの待ち状態を表し、手元の証拠が有効なら、ブラウザが再計算した後の Cast は成功します。

自票のビットマップ証明を取得できない場合、`counted_my_vote_included` は `not_run` になります。S5 で対象がユーザー票なら自票チェックも失敗し、ボット票なら通常成功します。

## 4 段階と最終理由

| 段階・理由               | S0                              | S1                   | S2                         | S3               | S4                         | S5                                   |
| ------------------------ | ------------------------------- | -------------------- | -------------------------- | ---------------- | -------------------------- | ------------------------------------ |
| Cast（ブラウザ再計算後） | 成功                            | 成功                 | 成功                       | 成功             | 成功                       | 成功                                 |
| Recorded                 | 成功                            | 成功                 | 成功                       | 成功             | 成功                       | 成功                                 |
| Counted                  | 成功                            | 失敗                 | 失敗                       | 失敗             | 失敗                       | 失敗                                 |
| STARK                    | 成功                            | 成功                 | 成功                       | 成功             | 成功                       | 成功                                 |
| 主な最終理由             | 完全な証拠なら `fully_verified` | `user_vote_excluded` | `published_tally_mismatch` | `votes_excluded` | `published_tally_mismatch` | 除外対象に応じて S1 または S3 と同じ |

Recorded が成功するのは、各シナリオが掲示板の既存エントリをそのまま残すためです。ブラウザが保存した投票の記録がサーバーの値と一致することも、この表の前提です。STARK が成功する理由と、S2 / S4 の検出に表示値との比較が必要な理由は、[シナリオ本文](scenarios.md)で説明しています。

S0 でも、STH 未設定など補助チェックが未実行なら `verified_with_limitations` です。一票除外を検出し、自票の包含チェックが成功でも失敗でもない場合は `votes_excluded_unknown` です。ほかの失敗がなく、必須証拠が足りない場合は `missing_evidence` です。

## 証明の完了を待つ間

STARK が `not_run` / `running` の間、依存する Counted チェックは通常 `not_run` / `pending` です。公開入力の形式・重複は先に確認でき、正の除外数や異常なカウントも先に失敗を示せます。STARK 自体が失敗すると、それに依存するチェックも失敗になります。正確な対象 ID は [STARK 結果への依存](../verification/checks-catalog.md#stark-結果への依存)に示します。

これらは集約前のチェック結果です。最終表示には、ブラウザでの Cast、証拠不足、開発用レシート、表示準備の状態も反映します。成功ラベルの条件は [Verified の表示条件](../verification/gating-logic.md)に示します。

<!-- source: packages/api-contract/src/routes/inventory.ts, packages/api-contract/src/schemas/finalizations.ts, packages/api-contract/src/schemas/verification.ts, apps/api/src/server/api/handlers/verify.ts, apps/web/src/routes/verify/lib/local-cast-evidence.ts, apps/web/src/routes/verify/lib/verification-data.ts, packages/verification/src/verification/scenario-projection.ts, packages/verification/src/verification/engine/evaluate-checks.ts, packages/verification/src/verification/verification-checks.ts, packages/verification/src/verification/verification-summary.ts, packages/verification/src/verification/verification-presentation-policy.ts, packages/application/src/finalize/usecases/finalize-session.ts, packages/application/src/finalize/usecases/finalize-sync.ts, packages/application/src/finalize/finalization-result.ts, infra/lambdas/finalization-writer/handler.ts, apps/web/src/mock-api/fetcher.ts -->
