# 参考文献

本システムの設計に関連する主要文献を掲載します。

**[1]** J. Benaloh, R. Rivest, P. Y. A. Ryan, P. Stark, V. Teague, P. Vora.
"End-to-end verifiability," arXiv:1504.03778, 2015.
<https://arxiv.org/abs/1504.03778>

E2E 検証可能投票の基本モデル（Cast As Intended / Recorded As Cast / Tallied As Recorded）を定義した文献です。
本システムの検証モデルは、この三段階（三つ目を Counted-as-Recorded と呼ぶ）に、STARK の検証を第四段階として加えています。

**[2]** M. Harrison, T. Haines.
"On the Applicability of STARKs to Counted-as-Collected Verification in Existing Homomorphic E-Voting Systems,"
in _Financial Cryptography and Data Security: FC 2024 International Workshops_, LNCS, Springer, 2025（First Online 2024）.
<https://doi.org/10.1007/978-3-031-69231-4_4>

STARK 証明を投票集計の検証に適用する設計根拠を示した論文です。
本システムの Counted-as-Recorded 段階における zkVM 証明設計と関連が深い文献です。

**[3]** V. Farzaliyev, J. Willemson.
"End-To-End Verifiable Internet Voting with Partially Private Bulletin Boards,"
in _Electronic Voting: E-Vote-ID 2025_, LNCS, vol. 16028, Springer, 2026（First Online 2025）.
<https://doi.org/10.1007/978-3-032-05036-6_5>

[2] の研究を拡張し、STARK ベースの E2E 検証可能投票において Cast-as-Intended 検証と掲示板のプライバシー設計を統合した論文です。
本システムの掲示板構成と検証パイプライン設計に関連するテーマを扱っています。

**[4]** B. Laurie, A. Langley, E. Kasper.
"Certificate Transparency," RFC 6962, IETF, 2013.
<https://datatracker.ietf.org/doc/html/rfc6962>

追記専用 Merkle ツリーの包含証明と整合性証明を定義した Experimental RFC です（現在は RFC 9162 により置き換えられています）。
本システムの掲示板は、この仕様のハッシュ規則（`0x00` リーフ / `0x01` ノード）と証明アルゴリズムに基づく CT スタイル実装を採用しています。

**[5]** J. Benaloh. "Ballot Casting Assurance via Voter-Initiated Poll Station Auditing," EVT 2007.
<https://www.usenix.org/conference/evt-07/ballot-casting-assurance-voter-initiated-poll-station-auditing>

投票者が投票と監査を選択する Benaloh Challenge の背景文献です。このデモの Cast-as-Intended は、ブラウザに保持した選択肢と乱数で投票コミットメントを再計算する方式です。

**[6]** A. Fábrega, J. Cable, M. A. Specter, S. Park. "Cryptographic Verifiability for Voter Registration Systems," arXiv:2503.03974, 2025.
<https://arxiv.org/abs/2503.03974>

有権者登録を監査する VRLog の研究です。追記専用ログの応用を扱う背景文献で、このデモの掲示板の実装仕様は [4] です。

**[7]** S. Chaliasos et al. "SoK: What Don't We Know? Understanding Security Vulnerabilities in SNARKs," USENIX Security 2024.
<https://www.usenix.org/conference/usenixsecurity24/presentation/chaliasos>

証明システムの実装リスクを理解するための背景文献です。SNARK 実装の調査を扱い、このデモの STARK レシートの検証手順は [10] に基づきます。

**[8]** U.S. Election Assistance Commission. "End to End (E2E) Protocol Evaluation Process."
<https://www.eac.gov/voting-equipment/end-end-e2e-protocol-evaluation-process>

E2E 投票プロトコルの評価項目を知るための背景資料です。このデモが実行する検査とその範囲は[検証モデル](../verification/index.md)で定義します。

**[9]** RISC Zero. "Understanding I/O In the zkVM."
<https://dev.risczero.com/api/zkvm/tutorials/io>

実装で使う入出力 API の資料です。ホストが入力を渡し、ゲストは `env::read` で読み取り、`env::commit` で集計結果をジャーナルに書き込みます。

**[10]** RISC Zero. "Receipts 101."
<https://dev.risczero.com/api/zkvm/receipts>

実装が扱うレシート、seal、ジャーナルの関係を説明しています。検証サービスは期待する Image ID で `Receipt::verify` を実行します。

**[11]** RISC Zero. "Cryptographic Security Model."
<https://dev.risczero.com/api/security-model>

採用している zkVM の暗号学的な保証と前提を説明する背景資料です。レシートで確認できる計算の正しさと、掲示板への記録や投票者の検査との境界は[ゲストプログラム](../zkvm/guest-program.md#ジャーナルの信頼モデル)で説明します。
