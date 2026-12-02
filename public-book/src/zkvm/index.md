# zkVM による集計証明

この部では、投票の検査と集計を zkVM という仮想マシンの中で実行し、その計算の証明を生成して検証する仕組みを説明します。zkVM の中で計算するプログラムをゲスト、入力を準備してゲストを実行し、証明を生成するプログラムをホストと呼びます。検証者は、期待するゲストの識別子である Image ID を事前に選び、受け取った証明がそのゲストの実行証明であることを検証します。

証明が示すのは、期待するプログラムが実行され、ジャーナルの値を出力したことです。入力の公開部分との対応は、入力コミットメントで確かめます。ゲストの公開出力には、候補ごとの得票数のほかに、提示されなかったスロットの数と、位置ごとの提示と計上の状態をまとめた二つの Merkle ルートが入ります。掲示板の票が集計から抜けていないことは、これらの値で確認します。全体を Verified と判定するには、四段階の必須チェックすべての成功が必要です（[Verified の表示条件](../verification/gating-logic.md)）。

この部の各ページは、次の内容を定義します。

- [zkVM の基礎](foundations.md): zkVM、ジャーナル、レシート、Image ID の基礎と、RISC Zero を使う理由。
- [ゲストプログラム](guest-program.md): ゲストの検査内容、スロットとレコードの数え方、ジャーナルの各値、入力の上限。
- [Image ID とゲストの識別](image-id.md): Image ID の導出、マッピング、期待値の決め方。
- [入力コミットメント](../protocol/input-commitment.md): 証明に使った入力と公開入力の対応を確かめるハッシュの形式。
- [ビットマップ Merkle 証明](../protocol/bitmap-merkle.md): 自票の提示と計上の状態を確かめる証明と、その公開範囲。
- [ホストと証明生成](host-and-proving.md): 入力の構築、ホストの実行と出力、ローカルの同期実行、開発モード。
- [検証サービス](verifier-service.md): レシートを検証する CLI の入力、検証の手順、レポート、呼び出し経路。

<!-- source: zkvm/, packages/zkvm-contract/src/zkvm/, verifier-service/, infra/docker/entrypoint.sh, infra/lambdas/verification-worker/, public/imageId-mapping.json -->
