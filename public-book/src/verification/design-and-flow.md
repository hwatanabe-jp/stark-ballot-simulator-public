# 検証の実行フロー

「検証へ進む」を押すと、ブラウザとサーバーがそれぞれの持つ証拠を使って確認を始めます。ブラウザは投票時に保存した選択肢、乱数、投票の記録を使い、サーバーは保存済みの掲示板の証拠、集計入力、STARK レシートを使います。

## 検証処理の分担

| 実行場所          | 確認すること                                                                                               | ブラウザが受け取るもの                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| ブラウザ          | 手元の投票内容からコミットメントを再計算し（Cast）、保存した投票の記録を投票レシートと比較する（Recorded） | サーバーから取得した投票レシートを、手元の値と照合する |
| TypeScript API    | 掲示板の証明、公開入力、集計の包含・完全性・表示値を確認する（Recorded / Counted）                         | チェック結果と、それを説明する投票・集計の情報         |
| Rust 検証サービス | 指定 Image ID に対して STARK レシートを検証し、レシート内のジャーナルを保存済みの値と比較する              | API を通じて検証状態とレポートの情報                   |

API の検証応答には全 22 チェックが並び、Cast の 4 チェックは `not_run` です。投票者の意図の照合には、ブラウザにある選択肢と乱数が必要なためです。ブラウザはこの 4 件をローカルで再計算した結果に置き換えます。続いて、投票時に保存した `voteId`、位置、ルートを応答の投票レシートと比較し、違いがあれば [`recorded_consistency_proof`](checks-catalog.md#recorded_consistency_proof) を失敗にします。そのうえで、共通の[表示判定規則](gating-logic.md)を適用します。

この画面の Recorded / Counted と STARK の結果には、サーバーが行った検証の報告を使います。Recorded のうち、投票時の記録との比較は、ブラウザが保存した値で行います。ブラウザは応答の受け取り時に、返された証拠から一部のチェック（投票時の包含証明、位置、除外数、得票数の比較など）を計算し直し、報告と食い違う応答を拒否します。Cast のチェックはブラウザ内で再計算します。サーバーの報告から独立してレシートや公開入力を調べる場合は、[手元での検証](../reproducibility/index.md)を行います。ZIP に含まれる証拠がその検証範囲で、手元の投票意図や自票の証拠は別途必要です。

## 検証画面の処理

結果画面は、集計結果をその `finalizationId` とともに保存します。「検証へ進む」を押すと開始時刻を記録し、必要なら STARK 検証を先に起動して、完了を待たずに検証画面へ移ります。

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant A as API
  participant R as Rust 検証サービス
  B->>A: この集計の STARK 検証を開始
  Note over B: 結果画面から検証画面へ移る
  par STARK 検証
    A->>R: レシート、期待 Image ID、保存済みジャーナルを渡す
    R-->>A: 検証レポート
    Note over A,R: 検証結果を保存。AWS では、受け渡しと保存をワーカーが行う
  and 状態の取得
    loop STARK の完了を待つ
      B->>A: 同じ集計の検証状態を取得
      A-->>B: 状態とチェック結果
      B->>B: 取得データと手元の票から Cast を評価
    end
  end
  B->>B: 四段階の結果をまとめて表示
  B->>B: 共通の規則で最終表示を決定
```

検証の開始には `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification`、状態の取得には同じパスの `GET` を使います。AWS では POST がキューへ仕事を渡し、[検証ワーカー](../aws/verification-worker.md)が検証サービスを動かします。ローカルでは、選択されたローカル保存先のバンドルを直接検証します。

検証画面は、ブラウザに保存された集計結果と開始時刻から処理を引き継ぎ、必要ならそこで STARK 検証を起動します。開始時刻がなく、サーバーの検証状態も `not_run` の場合は、自動開始しません（[継続の条件](../api/session-lifecycle.md#投票から検証へ進む条件)）。

Cast は、取得した検証データから画面用の結果を組み立てる際に評価します。四段階の結果は、必要な STARK 検証の待機を終えてからまとめて表示します。ポーリングのタイムアウトと通信失敗は、検証実行の失敗として表示します。

## 証拠不足と不正な証拠

投票時の証拠を取得できない場合は、証拠不足として扱います。取得できた場合は、インデックスやコミットメントを保存済みの票と照合し、食い違いがあれば不一致として扱います。

検証リソースの内部では、この違いを次のように扱います。

| 状況                                                                                                                                                     | 検証 GET の応答                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 集計結果は有効だが、投票時の完全な証跡を取得できない（読み取り時に作り直した包含証明が、保存した投票時のルート、位置、ツリーサイズと合わない場合を含む） | `200` の応答内で `voterEvidence.availability = "unavailable"`。投票レシートに依存する Recorded の必須チェック 3 件は `not_run` となる。表示する理由は[判定順序](gating-logic.md#ステータスの判定順序)で決まる |
| 検証の読み取りの準備で、集計の成果物、セッションの記録、投票者の証拠の不整合を検出した（投票レシートとコミットメントの不一致など）                       | `500 INVALID_FINALIZATION_ARTIFACT` を返し、破損として表示する                                                                                                                                                |
| 保存された集計レコード自体を読み込めない                                                                                                                 | `500 INTERNAL_ERROR` を返す                                                                                                                                                                                   |
| 集計未完了、未投票、認可条件を満たさない                                                                                                                 | 各前提条件に対応する `400` 系のエラーを返す                                                                                                                                                                   |

古い集計 ID は `404 VERIFICATION_NOT_FOUND` となり、取得不可として表示します。破損・取得不可のどちらもポーリングを終了し、Verified を表示しません。[API エンドポイント](../api/endpoints.md)

取得した JSON は、チェック評価の前に形式と相互整合性を検査し、合わないものは拒否します。教育用シナリオの「表示集計だけが違う」という状態は、その差を失敗の証拠としてそのまま保持します。

## 判定後に記録する観測

最終表示が確定し、保留中のチェックがなく、サーバー応答と STARK の終了状態を確認できた後、ブラウザは観測 API へ送信します。送るのは Cast の 4 チェックの状態だけで、サーバーは残りの証拠から観測内容を組み立てます。

この送信は運用上の集計に使います。失敗しても、すでに確定した検証結果は変わりません。同じ集計についての再送と競合の扱いは、[観測 API](../api/endpoints.md#post-apisessionssessionidfinalizationsfinalizationidverificationobservations)に定めています。

<!-- source: apps/web/src/api/verification.ts, apps/web/src/routes/result/page.tsx, apps/web/src/routes/verify/page.tsx, apps/web/src/routes/verify/lib/local-cast-evidence.ts, apps/web/src/routes/verify/lib/verification-data.ts, apps/web/src/routes/verify/lib/verification-presentation.ts, apps/web/src/routes/verify/hooks/useVerificationData.ts, apps/web/src/routes/verify/hooks/useVerificationSequence.ts, apps/web/src/routes/verify/hooks/useVerificationObservation.ts, apps/api/src/server/api/handlers/verify.ts, apps/api/src/server/api/handlers/verificationRun.ts, apps/api/src/server/api/handlers/verificationObservation.ts, packages/api-contract/src/routes/inventory.ts, packages/api-contract/src/schemas/verification.ts, packages/application/src/verification/prepare-verification-read.ts, packages/verification/src/verification/build-verification-steps.ts, packages/verification/src/verification/engine/derive-stages.ts, packages/verification/src/verification/verification-presentation-policy.ts, packages/verification/src/verification/verification-summary.ts -->
