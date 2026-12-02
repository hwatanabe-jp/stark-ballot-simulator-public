# 証拠の取得と独立検証

この部は、検証画面から取得する公開バンドル `bundle.zip` について、公開する範囲、中身、ローカルでの監査手順を説明します。実証明の ZIP は、STARK レシートと、その計算に対応する公開入力・出力を含みます。これを使うと、サーバーの報告から独立して、手元で証明を検証できます。

[公開証拠と非公開情報](../verification/public-boundary.md)は、公開する証拠と公開しない情報、その理由、取得経路を定義します。[バンドル構造](../verification/bundle-structure.md)は、ZIP の中身、各ファイルの形式、同期・非同期での作り方、保存場所を示します。[ローカル監査手順（Ubuntu）](audit-bundle.md)は、監査の準備、コマンド、検査項目、失敗時の対応を示します。

## ローカル監査の流れ

ローカル監査は、証明の有効性とファイル間の対応を、次の順に確認します。

```mermaid
flowchart TB
  I["手元で選んだ期待 Image ID"] --> R["STARK レシートを検証"]
  R --> J["証明内の出力と journal.json を比較"]
  J --> P["公開入力・選挙設定と照合"]
```

確認するのは、期待したプログラムの本番用レシートを検証できること、証明内の出力が `journal.json` と一致すること、公開入力と選挙設定・締切時の掲示板がその出力に結び付くことです。投票位置の欠落や不採用がないことと、得票数の合計も調べます。有効な証明に別の集計の `journal.json` や公開入力を添えた ZIP は、この照合で失敗します。

期待する Image ID は、検証したいリリースに対応するソースの `public/imageId-mapping.json` から決めます。決め方の規則は [Image ID とゲストの識別](../zkvm/image-id.md)、監査できるレシートの範囲は[公開監査の対象範囲](audit-bundle.md#公開監査の対象範囲)に示します。

監査が確認するのは、ZIP に入った証拠の整合です。検証画面の最終判定は、ZIP の外にある証拠も使います。両者の対応は[監査の成功が示す範囲](audit-bundle.md#監査の成功が示す範囲)に示します。

<!-- source: scripts/docs/audit-bundle.sh, scripts/docs/audit-bundle.ts, apps/web/src/api/artifacts.ts, apps/api/src/server/api/handlers/verificationBundles.ts, packages/api-contract/src/routes/inventory.ts, packages/verification/src/verification/public-bundle-manifest.json, packages/verification/src/verification/verification-bundle.ts, packages/verification/src/verification/public-audit-artifacts.ts, packages/verification/src/verification/public-input-contract.ts, packages/verification/src/verification/verifier-service-report.ts, packages/zkvm-contract/src/zkvm/host-io.ts, packages/zkvm-contract/src/zkvm/types.ts, zkvm/host/src/main.rs, verifier-service/src/lib.rs, public/imageId-mapping.json -->
