# 投票記録と掲示板

サーバーは投票コミットメントを掲示板に記録し、その位置と掲示板の状態を投票レシートとして返します。コミットメントは選択肢と乱数から計算した値です。ブラウザは保存した選択肢と乱数から再計算し、サーバーが受理した記録との一致を検証します。

掲示板への記録と、その後の追記に対する整合性は、ルートハッシュと Merkle 証明で確認します。たとえば、インデックス 0 のユーザー票に 63 票が追加された場合、最初の記録が 64 票の掲示板にも残っていることを検証します。

この部の各ページは、次の内容を定義します。

- [投票コミットメント](commitment.md): コミットメントの形式と、投票先を秘匿できる範囲。
- [CT Merkle ツリー](ct-merkle.md): 掲示板のツリー、包含証明、整合性証明。
- [STH ダイジェスト](sth-digest.md): 掲示板の状態を別の記録源と照合する方法。利用者ごとに異なる掲示板を提示するスプリットビューの検出に使います。

票が集計に採用されたことは、[zkVM による集計証明](../zkvm/index.md)で検証します。集計ゲストは掲示板のルートを受け取り、得票数に加える票がその掲示板に含まれることを検査します。

<!-- source: packages/zkvm-contract/src/zkvm/types.ts, packages/zkvm-contract/src/zkvm/bitmap.ts, packages/merkle/src/, packages/verification/src/merkle/, packages/domain/src/lib/bulletin/, packages/verification/src/verification/sth-verifier.ts -->
