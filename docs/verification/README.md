# STARK Ballot Simulator 検証バンドル & 検証フロー（現行実装）

本仕様は `apps/`、`packages/`、`infra/` と、guest 集計の `zkvm/`、receipt 検証の `verifier-service/` に基づきます。

## 実装の参照先

| 対象                                        | 実装                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 検証ステップ/チェック生成                   | `packages/verification/src/verification/build-verification-steps.ts`, `packages/verification/src/verification/build-verification-checks.ts`                                                                                                                                                                                                               |
| チェック定義                                | `packages/verification/src/verification/verification-checks.ts`                                                                                                                                                                                                                                                                                           |
| evidence acquisition / check context        | `apps/api/src/server/api/handlers/verify.ts`（取得）、`packages/verification/src/verification/engine/{types,admit-evidence,evaluate-checks}.ts`（admission・評価）                                                                                                                                                                                        |
| verification resource GET                   | `apps/api/src/server/api/handlers/verify.ts`                                                                                                                                                                                                                                                                                                              |
| verification resource POST                  | `apps/api/src/server/api/handlers/verificationRun.ts`                                                                                                                                                                                                                                                                                                     |
| verification observation POST               | `apps/api/src/server/api/handlers/verificationObservation.ts`                                                                                                                                                                                                                                                                                             |
| shared presentation policy                  | `packages/verification/src/verification/verification-presentation-policy.ts`                                                                                                                                                                                                                                                                              |
| verifier report / process protocol          | `packages/verification/src/verification/verifier-service-report.ts`, `packages/node-adapters/src/verifier-service-client.ts`                                                                                                                                                                                                                              |
| browser-local cast checks                   | `packages/verification/src/verification/local-cast-checks.ts`、`packages/verification/src/verification/recorded-cast-checks.ts`、`apps/web/src/routes/verify/lib/local-cast-evidence.ts`                                                                                                                                                                  |
| bundle/report 配布                          | `packages/application/src/verification/artifact-reader.ts`、`packages/node-adapters/src/local-artifact-reader.ts`、`packages/aws-adapters/src/aws/s3-artifact-reader.ts`、`apps/api/src/server/api/handlers/verificationBundles.ts`                                                                                                                       |
| public bundle manifest                      | `packages/verification/src/verification/public-bundle-manifest.{json,ts}`                                                                                                                                                                                                                                                                                 |
| sync artifact payload / ZIP 生成・admission | `packages/verification/src/verification/verification-bundle.ts`（pure payload）、`packages/node-adapters/src/verification-bundle.ts`（永続化・ZIP 生成・completed-archive admission）                                                                                                                                                                     |
| S3 artifact publication                     | `packages/aws-adapters/src/finalize/publish-verification-artifacts.ts`、`apps/api/src/server/composition/finalizationDependencies.ts`（sync policy の注入）                                                                                                                                                                                               |
| browser / CLI artifact response admission   | `packages/api-contract/src/http/artifact-response.ts`                                                                                                                                                                                                                                                                                                     |
| async bundle 生成                           | `infra/docker/entrypoint.sh`                                                                                                                                                                                                                                                                                                                              |
| bitmap proof / sidecar admission            | `packages/zkvm-contract/src/zkvm/bitmap-core.ts`、`packages/verification/src/merkle/bitmap-merkle-tree.ts`、`packages/application/src/finalize/{finalization-bitmap-admission,finalization-store}.ts`、`packages/aws-adapters/src/store/{dynamoSessionStore,fileMockSessionStore,mockSessionStore}.ts`、`apps/api/src/server/api/handlers/bitmapProof.ts` |
| finalization state / persisted codec        | `packages/application/src/finalize/{finalization-types,finalization-storage,finalization-record}.ts`                                                                                                                                                                                                                                                      |
| STH                                         | `apps/api/src/server/api/handlers/sth.ts`                                                                                                                                                                                                                                                                                                                 |

## 用語

- **receipt**: zkVM 実行の receipt artifact（`Receipt::verify(expectedImageId)` 対象）。`RISC0_DEV_MODE=1` の fake receipt は開発用 artifact であり、production STARK proof evidence ではない。Production STARK proof evidence として扱えるのは、dev-mode ではない verifier success のみ。
- **journal**: zkVM の公開出力。Rust host が receipt から decode する。sync の `journal.json` は executor の結果（mock は TypeScript）を投影する
- **input**: zkVM 入力（witness を含む。公開禁止）
- **public-input**: input から witness を除いた公開入力
- **verification.json**: verifier-service の full report（sync mock は API 生成の `dev_mode`）。公開 ZIP の対象外。配布は capability 必須の `/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report` のみ
- **bundle.zip**: 公開可能な証拠だけを収録したパッケージ
- **finalizationId**: create、current lifecycle、verification work、observation、bundle/report
  locator を一貫して識別する唯一の repository lifecycle ID。event の snake_case field は
  `finalization_id` で、nested verification identity へ fallback しない

## フローと endpoint/auth 契約

検証 route は path の `sessionId` と `finalizationId` を identity とし、credential は
`X-Session-Capability` だけを受け取ります。[API 契約](../ui/api-contract.md#active-ui-endpoint-details) が
各 endpoint の request、response、再送時の status を定義します。個票の CT proof はその session の
user vote または S3/S4 の対象 bot に限定し、所有権違反は `VOTE_NOT_FOUND` とします。
input-commitment は hash だけを返し、browser/CLI に private input や bot opening を配布しません。

create（sync `200` / async `202`）の `data` は strict な `FinalizationResource`、current GET（`200`）は同じ型か、集計作成前なら `null` です。
全 variant が `finalizationId`, `queuedAtMs`, `status` を持ち、状態別に `startedAtMs`, `completedAtMs`, `failedAtMs`, `timeoutAtMs` を要求します。
succeeded の `result` は `authority`（journal、host 申告の ImageID、任意の receipt・election manifest・close statement）、
derived `presentation`、`voterEvidence`（`available | verification-gated`）、`artifactAvailability` を持ちます。
bitmap の `available` は terminal success と同じ durable commit に admit された sidecar だけを表します。
集計 GET は保存済み状態だけを返し、実行基盤の状態照合は定期 writer が担います。

public-audit 3点、receipt、receipt publication、bitmap evidence は各々 `available | unavailable` です。
application の pure codec が union と file/DynamoDB 共通の flat record を相互変換し、adapter は I/O のみを担います。

public finalization schema は authority、journal、report、public-audit、voter evidence、bitmap、
tamper/scenario の重複事実を相互照合します。矛盾した payload を補正・正規化せず、external JSON
admission で reject します。

`POST /api/internal/sessions/:sessionId/finalizations/:finalizationId/callback` は API-local
internal HMAC route で、public route inventory、browser contract、API Gateway/Lambda mode には
含めません。path と payload の session/finalization identity は一致しなければなりません。

## `GET /api/sessions/:sessionId/finalizations/:finalizationId/verification`

通常の画面は journal 本体を要求しません。`include=journal` を指定した場合だけ `journal.value` を返します。
[検証 resource の API 契約](../ui/api-contract.md#verification-artifact-authority-と-admission) が公開フィールドと admission を定義します。
available resource では path identity、proof authority、journal、report、check/step、voter evidence、
scenario、presentation policy を相互照合します。exact CT proof 不在・`CT_PROOF_UNAVAILABLE` は
`voterEvidence.availability="unavailable"`（投票レシートに依存する Recorded の必須 check 3 件は `not_run`）、他の store error は HTTP エラーです。

### Authority と count semantics

- `journal.value` は、`include=journal` で要求したときに返す保存済み journal です。guest が出力する 19 field は、検証時に verifier が receipt 内の journal と比較します。host が付ける `imageId` と、mock の TypeScript 生成 journal は比較の対象外です。
- `proofAuthority` の `verifiedTally`, `bulletinRoot`, `sthDigest`, `seenIndicesCount`, `missingSlots`, `invalidPresentedSlots`, `rejectedRecords`, `excludedSlots`, `seenBitmapRoot`, `includedBitmapRoot`, `inputCommitment`, `treeSize`, `totalExpected` は admitted journal authority から project されます。
- `publicInputAuthority`, `electionManifest`, `closeStatement` は journal-derived cache ではありません。input-side authority、election-config-derived artifact、hybrid artifact として独立した整合性規則を持ち、handler は `counted_*` check の内部入力に使います。
- `presentation.tally`, `tamperDetected`, `tamperSummary`, `scenarioId` は presentation state であり、proof authority ではありません。
- `proofAuthority.imageId` は host-provided claim です。async 復元は host metadata の `journal.imageId` を優先します。expected ImageID はデプロイ済みの `public/imageId-mapping.json` のみから取得します。production verification が `success` となり、report の `expected_image_id` と `receipt_image_id` が一致した場合に、その `receipt_image_id` を proved identity として扱います。
- `missingSlots`: guest に提示されなかった bulletin slot 数
- `invalidPresentedSlots`: 提示された in-range slot のうち計上に失敗した slot 数
- `rejectedRecords`: 提示された record のうち検証で reject された record 数
- `excludedSlots`: slot-based の fail-closed signal。`> 0` なら全体検証は失敗する

journal / proof authority の count と tally の各値は `uint32`（0–4,294,967,295）、
`treeSize` は正の `uint32` です。加算結果も safe integer として検査し、次の関係を要求します。

- `sum(verifiedTally) + invalidPresentedSlots = seenIndicesCount`
- `seenIndicesCount + missingSlots = treeSize`
- `missingSlots + invalidPresentedSlots = excludedSlots`
- `rejectedRecords >= invalidPresentedSlots`
- 計上・提示のルートは種類別にblindするため、`invalidPresentedSlots = 0` でも同一性を要求しない。件数の分割条件とゲストの `included ⊆ seen` 検査を維持する。

journal ではさらに `sum(verifiedTally) = validVotes`、`validVotes + invalidVotes = totalVotes`、
`rejectedRecords = invalidVotes` を要求します。`totalExpected` と `treeSize` の不一致は
検証失敗を表す証拠として admission でき、成功判定では `counted_expected_vs_tree_size` が検出します。
公開 `presentation.tally` も各値を `uint32` に限定し、A–E の合計と `totalVotes` の一致を要求します。
公開 tally と proof tally の一致は `counted_tally_consistent` が検証します。

`missingIndices` / `invalidIndices` / `countedIndices` / `excludedCount` は journal の未定義フィールドです。
server/browser admission はこれらを reject し、
canonical field への修復、正規化、fallback を行いません。untyped な journal-like payload を
扱う defensive sanitizer は、これらの存在を検出した場合に terminal success を `failed` へ
downgrade するだけで、その payload を current journal として admission / projection しません。
これは malformed state の fail-closed 検出であり、旧 shape の reader ではありません。個票の
状態は count field だけで説明せず、`seenBitmapRoot` / `includedBitmapRoot` と private bitmap
artifact を使います。

### Fail-closed response

検証 GET の `200` は `availability: "available"` のリソースを返します。
古い集計 ID は `404 VERIFICATION_NOT_FOUND`（`Cache-Control: no-store`）、保存された証跡の不整合は
`500 INVALID_FINALIZATION_ARTIFACT`（投票時の記録と合わない CT proof は上記の unavailable）、未投票は `400 USER_NOT_VOTED` です。読み取り失敗の内部理由はサーバーログに記録します。
UI は古い ID を取得不可、証跡の不整合・応答形式の不正・応答 ID の不一致を破損として表示し、ポーリングを終了します。CLI は検証を中断します。

`SESSION_NOT_FINALIZED` や `USER_NOT_VOTED` などの auth / capability / precondition failure は
`400` 系です。詳細な finalized-artifact contract は `verify.ts`, `verificationRun.ts`,
`currentFinalization.ts`, bundle download route の tests を source of truth とします。

## `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification`

strict-empty-body POST は terminal なら ImageID 解決前に保存済み status を `200` で返します。
新規実行は ImageID を解決し、`Receipt::verify(expectedImageId)` と、receipt 内の journal と保存済み finalization の journal の一致を要求します。running は再送も `202`、AWS は投入記録がなければ再投入します。
古い finalization ID の検証 POST は `409 FINALIZATION_NOT_CURRENT` で拒否します。

- AWS target runtime の authoritative `s3BundleKey` は
  `recordType: "verification-work"` と current `finalizationId` を持つ exact work item として
  verification queue に投入し、queue-triggered `verification-worker` が処理する。API は worker
  Lambda を同期 invoke しない。worker は work の `finalizationId` で succeeded finalization を読み、その
  journal を verifier に渡す。該当 record のない work は stale として破棄する
- local profile は S3 locator を受理せず、trusted local bundle と admitted finalization の journal を直接
  `verifier-service` に渡す。artifact backend と profile の混在は fail closed する
- verifier の full report は protected `verification.json` として保存する
- DynamoDB-backed runtime は verification state を session identity / voting /
  finalization item へ混在させず、`sessionId` と current `finalizationId` で scope した exact
  verification-result record に保存する。verifier が report を返した terminal result では、
  admitted report もこの record に含まれる
- GET verification resource の `verifierResult.report` は状態により optional だが、report を
  browser / CLI へ artifact として配布する唯一の contract は capability で保護された
  `/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report` である。Dynamo record
  の存在は public bundle や unauthenticated report delivery を許可しない

verifier-service report の wire authority は verification package の1つの exact schema です。
`bundle_path` / `receipt_path` を含む protected wire artifact をそこで admit し、application/public
向けには path field を落とす named projection を使います。`duration_ms` は JavaScript safe integer、
ImageID、RFC 3339 timestamp、basename-only path、status ごとの `errors` / `dev_mode_receipt` の
相関を同じ parser が検証します。success report は `expected_image_id = receipt_image_id`、
dev-mode report は `receipt_image_id` が null でない場合に同じ一致を要求します。
verification resource は failed report を含め、存在する report の `expected_image_id` と
`proofAuthority.imageId` も照合します。Node process protocol が受理する組は
`0/success`, `2/dev_mode`, `3/failed` だけです。exit `1`、report `null`、未知の exit code、
malformed report、exit/status mismatch は report を trusted state に入れる前に fail closed します。

保存される verification result も status-specific union です。`not_run` / `running` は report を
持てず、terminal report がある場合は result status と一致しなければなりません。
success/dev-mode に infrastructure failure category を付けることや、failed result に `none` を
付けることは admission で拒否します。report を持たない intentional mock/status-only state は
この相関を緩める compatibility shape ではなく、union の明示 branch です。

`stark_receipt_verify` は required check ですが、それだけで全体を Verified にすることはできません。

## `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification/observations`

観測は、取得対象と一致する検証 resource が admission 済みで、STARK が terminal、sequence が完了し、
pending / running の check がなく、同じ finalization の Cast 4 status が揃った時に送ります。
session、finalization と4 status の fingerprint で送信中・送信済みの重複を防ぎます。
[観測 API](../ui/api-contract.md#post-apisessionssessionidfinalizationsfinalizationidverificationobservations) には
`castChecks` の status だけを渡し、投票の opening、receipt、summary や server check は送りません。
server は session capability と current finalized finalization の一致を確認し、残りの
check、STH requirement、slot context、scenario、verifier failure category、dev-mode evidence を
server authority から再構成します。DynamoDB の verification-result record は admitted report
を保持し得ますが、verification-observation record は proof/finalization authority や report を
複製せず、観測 fingerprint と idempotency metadata だけを保持します。

同一 finalization では最初の観測だけを session store の conditional record で受理します。
同じ fingerprint の再送は idempotent、異なる fingerprint と stale finalization は dedicated `409`
conflict です。いずれも event を二重 emit しません。marker は full-session の stale write でも
消えない persistence guard に含めます。CAS 成功後に event emit を最大1回試みますが、
CloudWatch delivery の exactly-once 保証ではありません。

観測は画面の verdict に影響しません。browser は同じ fingerprint の 4xx（`408` / `425` / `429` を除く）を terminal とします。
他の失敗（成功応答の schema 不正を含む）は依存状態の変化時に再試行します。timer は使いません。

## 検証 check と verdict authority

check ID、category、base metadata は[チェック定義](../../packages/verification/src/verification/verification-checks.ts)が所有します。

```text
Cast:    cast_receipt_present, cast_choice_range, cast_random_format, cast_commitment_match
Recorded: recorded_commitment_in_bulletin, recorded_index_in_range, recorded_root_at_cast_consistent,
         recorded_inclusion_proof, recorded_consistency_proof, recorded_sth_third_party
Counted: counted_input_sanity, counted_unique_indices, counted_unique_commitments, counted_tally_consistent,
         counted_missing_indices_zero, counted_expected_vs_tree_size, counted_election_manifest_consistent,
         counted_close_statement_consistent, counted_my_vote_included, counted_input_commitment_match
STARK:   stark_image_id_match, stark_receipt_verify
```

- base required checks は Cast 4 checks、`recorded_index_in_range`, `recorded_inclusion_proof`, `recorded_consistency_proof`、Counted 10 checks、`stark_image_id_match`, `stark_receipt_verify`
- `recorded_sth_third_party` は通常 optional だが、STH source が設定されている場合は effectively required となり blocking
- required check の failed、`not_run`、`pending`、`running`、または欠落は fully verified を block
- `recorded_consistency_proof`, `counted_missing_indices_zero`, `counted_expected_vs_tree_size`, `counted_election_manifest_consistent`, `counted_close_statement_consistent`, `stark_receipt_verify` の failed は hard-failure signal
- `counted_my_vote_included`, `counted_input_commitment_match`, `stark_image_id_match` も required であり、失敗は fully verified を block する。`stark_image_id_match` と `stark_receipt_verify` の failed は explicit proof failure としても判定する
- `missingSlots` / `invalidPresentedSlots` / `excludedSlots` が正数、非負 safe integer の範囲外、または3値の partition が不整合の場合も hard-failure signal

`recorded_as_cast` / `counted_as_recorded` / `stark_verification` の step status は、その stage で
required となる check 群から server-side に導出します。`cast_as_intended` は GET verification resource では
`castSource='client'` のため server-side で `not_run` とします。verify page は admitted
verification resource の `voterEvidence` から receipt を取得し、browser session の
`electionId` / `myVote` / `myRand` と組み合わせて local check を再計算します。続けて、browser session に保存した
`voteId` / `bulletinIndex` / `bulletinRootAtCast` を receipt と比較します。不一致なら
`recorded_consistency_proof` と `recorded_root_at_cast_consistent` を `failed`、保存がなければ `not_run` にします
（server の `failed` は保ちます）。

summary、stage status、fully-verified label eligibility、display precedence の単一 authority は
`packages/verification/src/verification/verification-presentation-policy.ts` です。browser-local
cast calculation は `local-cast-checks.ts`、保存した cast record との比較は `recorded-cast-checks.ts` が
所有します。web、CLI flow、develop smoke は、両方の結果を server checks に反映してから同じ policy を再評価します。policy は checks と
`missingSlots/invalidPresentedSlots/rejectedRecords/excludedSlots` context を受け取ります。

### ブラウザでの開始・表示・中断

1. `/result` で検証を要求します。`/verify` は browser session の ID と canonical finalized snapshot の
   `finalizationId` で resource を取得し、path identity と schema を照合します。継続権限がなく STARK が
   `not_run` の直接アクセスではエラーと結果画面へ戻る操作を表示します。開始済みの検証は自動再開します。
2. [検証シーケンス](../../apps/web/src/routes/verify/hooks/useVerificationSequence.ts) は STARK が
   `not_run` なら一度 POST し、`not_run` / `running` の間、同じ resource を poll します。
   待機中は準備状態を表示します。timeout は STARK の失敗として扱います。
3. 検証開始前に `VERIFICATION_GATED_KEYS`（`user.voteReceipt`、`user.merklePath`）を保存・表示しません。
   実待機後に session identity と継続権限を再確認し、最新 payload の evidence を同じ session へ保存します。
   unmount、session 置換、権限失効後の応答は evidence や完了状態を公開しません。
4. Cast overlay と cast record の比較の後、共有 policy は required checks から stage status を導出し、verdict を判定します。4 stage は一括反映します。
   表示中の結果は保存した opening と cast record に結び付き、同じ session で値が変われば取り下げます。
   STARK 依存項目は既存の失敗を保持し、他は gate 成功まで pending、失敗時は failed です。
   sequence 完了で download を有効にします。pending / running が残れば最終 summary は出しません。
5. stage の `inputs` は定義から集約した metadata です。[カード](../ui/design-spec-transparent-trust.md#verification-card)
   は check の inputs で行直下の evidence を選びます。見出し・アイコンは optional を含む全行を集約し、verdict に使いません。

engine は identity/config、artifact acquisition、proof outcome、user receipt を independently
admitted な discriminated state として合成し、各 check には必要な context だけを渡します。
check result も status-specific で、success に failure detail を付ける、not-run に成功 evidence を
付ける、といった組み合わせは構築できません。fully verified branch は presentation policy 内の
private witness を持ち、required checks、hard-failure、development evidence、display status を
すべて確認した policy だけが生成できます。web はこの branch に narrow した場合だけ
「Verified」を表示します。

fully-verified label eligibility は、browser が Cast を overlay した後の resource について再検証します（server の GET 応答は Cast が `not_run` のため、この条件を満たしません）。S0、production
verifier success、整合する available voter evidence、全 required checks / stage の成功に加え、
次の公開事実が必要です。

- `missingSlots = invalidPresentedSlots = rejectedRecords = excludedSlots = 0`
- `treeSize = totalExpected = seenIndicesCount`
- 公開 tally の各候補数と合計が proof tally と一致
- tamper detection が false、`tamperedCount = 0`、存在する tamper summary に改ざんの事実がない

report、included journal、check metadata / status、step、presentation policy の矛盾は
fully-verified branch 以外でも reject します。status-only success は ImageID check の成功を
満たさないため、それだけでは Verified になりません。

- required check の欠落は public admission で拒否する。summary では進行中・失敗を優先し、残る欠落は `missing_evidence`
- missing と invalid の違いは説明文で表し、check 数は増やさない
- `counted_tally_consistent` 失敗時、proof、inclusion、completeness、input integrity、Recorded の必須項目が成功し、未知の check や必須項目の欠落・未実行・進行中がなければ `published_tally_mismatch`

## STH（設定した照合先との照合）

- browser は `VITE_STH_SOURCES` で必須性を判定し、API は `VITE_STH_MIN_MATCHES` を適用する
- 設定した source がすべて same-origin template の場合、照合先はこの server 自身で、外部の観測を含まない。画面は check の行にその旨を表示する
- same-origin source は exact template
  `/api/sessions/:sessionId/bulletin/sth`（optional `auditorId` query）で設定し、現在の session を
  typed path builder で解決して API 内で直接 project する
- absolute HTTPS auditor URL は app と同じ origin でも external source として取得し、
  session credential header を送らない
- external response は documented canonical flat record だけを admission し、
  wrapper や `digest` / `root` / `log_id` alias を受理しない
- source 設定時は consensus threshold を満たさない failure が Verified を block する。未設定時は optional
- same-origin route は `{ data: { sth: { ... } }, meta }` を返す。取得失敗・不正・不在は API が分類し、
  pure verifier は journal、admitted records、閾値、取得エラー、source 数から consensus を計算する

## Bitmap proof（個票 explainability）

- `GET /api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex` は
  `leaf: { value, nonce }` + `auditPath` を返す
- `kind` は `included | seen` の required path value
- `included` は counted された index、`seen` は prover に提示された index
- 1 slot = 1 leaf。非公開32-byte `bitmapSeed` から HMAC-SHA256 で kind / index 別 nonce を導出し、kind / index / value / nonce を葉へ拘束する。64票なら各ツリーに64葉。
- 通常の API usage では `i` を session の user vote index に限定する。隣接 slot や任意 index の inspection route はない
- proof source がある場合、現行 PoC の verification flow は proof を自動取得しうる。明示同意 gate はない
- 検証 GET が共有 verifier で leaf / auditPath を検証する（要求 kind / index、認証済み treeSize / root）。browser は結果を使う。seed と他票の nonce は非公開。
- endpoint は succeeded authority と保存 sidecar を読み、root、`treeSize`、bitmap length を journal と照合してから proof を生成する。不在・不一致は fail closed にする
- `counted_my_vote_included` は `included` proof 単独で計上を確認。除外時は `seenBitmapRoot` と `seen` proof で無効・未提示を区別し、root があっても proof 不在・不正なら `unknown_excluded`
- response は private cache として24時間 `immutable`

## Proof bundle

### Bundle directory artifacts

- `input.json`（private witness）
- `public-input.json`
- `election-manifest.json`
- `close-statement.json`
- `journal.json`（async: `*-output.json` から ZIP 用に生成）
- `receipt.json`（async: `*-receipt.json` を ZIP 用に改名）
- `metadata.json`（sync のみ）
- `verification.json`（protected full report）
- `included-bitmap.json`（private exact counted bitmap）
- `seen-bitmap.json`（private exact presented bitmap）

### Public `bundle.zip` manifest

sync:

```text
public-input.json, election-manifest.json, close-statement.json, receipt.json, journal.json, metadata.json
(+ optional) sth.json, consistency-proof.json
```

async:

```text
public-input.json, election-manifest.json, close-statement.json, receipt.json, journal.json
```

public bundle に絶対含めない artifact:

```text
input.json, verification.json, included-bitmap.json, seen-bitmap.json
```

この mode-aware manifest は default-deny です。sync builder は manifest-derived policy の
allowlist だけを収録し、required member を要求した上で completed ZIP を検査します。async
builder も同じ manifest を直接読み、未登録 member、required member の欠落、private member、
duplicate/case conflict、非 canonical path を含む completed ZIP を upload 前に拒否します。
配布時の reader admission は [Bundle/report delivery](#bundlereport-delivery) に従います。

sync は executor の結果、async は `included-bitmap.json`、`seen-bitmap.json` を検証し、bitmap-proof の private sidecar と terminal success を一括保存します。
included のみ・sidecar なしでも成功し得ます。AWS callback の retry 境界は `public-book/src/aws/async-prover.md` を参照。

`bundle.zip` は、公開可能なファイルを使う bundle-only audit 用です。`/verify` UI の verdict を
再現するには、session-scoped bulletin proof、bitmap proof、設定した照合先の STH evidence、
投票者が保存した opening と cast record も必要です。private artifact は ZIP の外に保ちます。公開向けの
audit 手順は `public-book/src/reproducibility/index.md` を参照してください。

## Bundle/report delivery

- `GET /api/sessions/:sessionId/finalizations/:finalizationId/artifacts/bundle` は `bundle.zip` を返す
- `GET /api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report` は protected `verification.json` の exact bytes を返す
- path の `finalizationId` は finalized authority の top-level `finalizationId` と一致しなければならない
- runtime composition は local または S3 reader を明示的に一つ選ぶ。unavailable/not-found を別 backend へ fallback させない
- local reader は complete `bundle.zip` を manifest-derived sync policy で再検査してから full/range bytes を返す
- S3 reader は ZIP を再 parse しない。publication 前に admission 済みの canonical object について、HEAD で固定した stable representation identity に bind された exact full/range bytes だけを返す
- `bundle.zip` は completed-archive admission 後に `Accept-Ranges: bytes` を返す。browser / CLI は byte-range response を結合し、4 MiB を超える bundle の range なし request は fail closed する
- `/artifacts/report` は small protected JSON を通常 body で返す。report が 4 MiB を超える場合は hosted payload limit を避けるため fail closed する
- browser / CLI は raw S3 URL や S3 redirect を public download contract として使わない

## 参考ドキュメント

- [UI 向け API 契約](../ui/api-contract.md)
- [知識パネル](../ui/knowledge-panel.md)
- [ゲストの集計規則と Journal](../../public-book/src/zkvm/guest-program.md)
