# 基本操作

通常シナリオ S0 を、投票から検証まで実行する手順です。Home、Vote、Aggregate、Result、Verify の順に操作します。S0 は改ざんを行わないシナリオです。

## 投票する

Home で開始すると、セッションが作成されます。Vote 画面で A〜E から一つを選択して送信します。ブラウザは送信前に選択肢と投票用の乱数を保存し、投票レシートとの照合に使います。受理後に返る投票 ID、掲示板での位置、その時点のルートも保存し、検証で使います。

サーバーは投票者の一票と 63 票のボット投票を保存してから、投票レシートを返します。レシートには、票を識別する値と掲示板上の位置が記録されています。投票者の票はインデックス 0 に置かれます。画面が投票完了を確認すると、自動的に集計へ進みます。

通信が途切れて応答を受け取れなかった場合は、同じ票を再送できます。ページを再読み込みした場合も、保存した選択と乱数で再送し、すでに記録された票があれば元のレシートを受け取ります。再送できるのは、最初に選んだ候補への票だけです。

ブラウザには、セッションのデータへのアクセス権を示す capability token も保存されます。検証に必要な情報の取得には、このセッションのトークンが必要です。

## 集計する

Aggregate 画面で S0 を選び、集計を開始します。サーバーは票を数えるとともに、どの入力からどの結果を得たかを示す証拠を作ります。この一連の作業を **集計確定（finalization）** と呼びます。

集計プログラムを実行したことを、あとから確かめられる暗号学的な証拠が **STARK 証明**です。集計が受付済みか実行中の間、ブラウザは集計状態を定期的に取得し、Prover の開始待ち・集計結果待ちのどちらかを表示します。応答の時点で集計が完了している場合は、この取得を省略します。成功すると Result 画面へ進み、候補ごとの得票数を表示します。失敗とタイムアウトは、Aggregate 画面にエラーとして表示します。

集計の完了時点では、集計結果と検証用の証拠が生成されています。結果の正しさは、次の検証操作で確認します。

## 検証する

Result から Verify へ進み、票の記録、集計への採用、計算の証明を検証します。証明を含むデータを STARK レシートと呼びます。レシートの検証が未開始なら開始し、実行中は結果を待ちます。ブラウザに保存した投票時の情報も、この段階で使います。

画面の **Verified** は、必要なチェックがすべて成功した場合にだけ表示します。実行中や証拠不足ならその状態を示し、データが食い違えば失敗を示します。たとえば、投票者の票が集計から抜けていれば、計算の証明が成功していても判定は失敗です。

掲示板の状態の照合先を設定していない環境では、本番用の証明で必須チェックがすべて成功した S0 も、Warning（制限付き）になります。この Warning が示すのは、照合が未実行であることです。公開デモは同じサーバーを照合先に設定しているため、必須チェックがすべて成功した S0 は Verified になります。照合先の条件は [STH ダイジェスト](protocol/sth-digest.md)で説明します。改ざんを検出した場合は失敗を表示します。

ローカル開発用の `pnpm dev` は、証明の代わりに動作確認用の代替データ（mock）を使います。実際の zkVM を動かして開発用レシートを使う構成もあります。どちらも画面や処理の動作を試すためのもので、必須のチェックが成功したときの表示は Demo Only です。

## 改ざんシナリオを試す

新しいセッションで投票し、Aggregate 画面で S1 を選択します。S1 は、投票者の票を掲示板に残したまま、集計プログラムに渡す入力から除外するシナリオです。

記録と集計は別々のチェックで検証するため、S1 では掲示板への記録の確認が成功し、集計への採用のチェックが失敗します。その他の操作と検出結果は[改ざんシナリオ一覧](tamper/scenarios.md)に記載しています。

## 証拠を取得する

検証画面から `bundle.zip` をダウンロードします。ZIP は計算の証明と、公開可能な入力・出力を含みます。これらを使うと、サーバーの検証結果から独立して、ローカルで証明を検証できます。

ダウンロードには capability token が必要です。ZIP は第三者へ共有できるように、秘密情報を除いて作られています。画面が保存するのは ZIP だけです。検証サービスのレポート `verification.json` は ZIP の対象外で、専用の API から取得します。実行手順は[ローカル監査手順（Ubuntu）](reproducibility/audit-bundle.md)を参照してください。

<!-- source: packages/api-contract/src/routes/inventory.ts, packages/api-contract/src/schemas/finalizations.ts, packages/api-contract/src/schemas/verification.ts, packages/runtime-config/src/env/runtimeProfile.ts, apps/web/src/api/client.ts, apps/web/src/api/finalizations.ts, apps/web/src/api/verification.ts, apps/web/src/api/artifacts.ts, apps/web/src/routes/HomePage.tsx, apps/web/src/components/vote/VoteForm.tsx, apps/web/src/components/vote/BotVotingProgress.tsx, apps/web/src/routes/aggregate/page.tsx, apps/web/src/routes/result/page.tsx, apps/web/src/routes/verify/page.tsx, apps/web/src/routes/verify/hooks/useVerificationData.ts, apps/web/src/routes/verify/hooks/useVerificationSequence.ts, apps/web/src/routes/verify/hooks/useVerificationObservation.ts, public-book/src/verification/public-boundary.md -->
