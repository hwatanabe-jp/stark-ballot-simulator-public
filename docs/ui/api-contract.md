# UI 向け API 契約（現行実装）

本書は、現在の route inventory、schema、handler、tests に基づき、現行 UI が利用する API と、
検証画面から参照可能な owner-scoped evidence API の契約をまとめる。

実装上の正は次の順で確認する。

1. `packages/api-contract/src/routes/inventory.ts`
2. `packages/api-contract/src/schemas/*` の各 resource module（canonical aggregate は
   `packages/api-contract/src/schemas/index.ts`）
3. `apps/api/src/server/api/routes/definitions.ts` と `routes/hono.ts`
4. `apps/api/src/server/api/handlers/*`、`apps/web/src/api/*` と route/schema/client tests

本書と実装が不一致の場合は実装を正とし、handler、schema、tests、関連ドキュメントを同時に更新する。

## Route inventory

Base path は `/api`。public route は `TARGET_API_ROUTE_CONTRACTS` で path/query/header/body を一度だけ検査する。
browser と mock は path builder と response schema を共有する。internal callback は Hono の `full` mode で別途登録する。

### Active UI / browser lifecycle

| Method | Path                                                                           | Auth scope                | 主用途                           |
| ------ | ------------------------------------------------------------------------------ | ------------------------- | -------------------------------- |
| POST   | `/sessions`                                                                    | public mutation           | セッション作成                   |
| POST   | `/sessions/:sessionId/votes`                                                   | path session + capability | ユーザー票の記録                 |
| GET    | `/sessions/:sessionId/progress`                                                | path session + capability | Bot 投票進捗                     |
| POST   | `/sessions/:sessionId/finalizations`                                           | path session + capability | 同期/非同期集計の開始            |
| POST   | `/sessions/:sessionId/finalizations/:finalizationId/cancel`                    | path session + capability | 進行中の非同期集計のキャンセル   |
| GET    | `/sessions/:sessionId/finalizations/current`                                   | path session + capability | 現在の集計 resource の取得       |
| GET    | `/sessions/:sessionId/finalizations/:finalizationId/verification`              | path session + capability | strict verification resource     |
| POST   | `/sessions/:sessionId/finalizations/:finalizationId/verification`              | path session + capability | STARK receipt 検証の開始/再取得  |
| POST   | `/sessions/:sessionId/finalizations/:finalizationId/verification/observations` | path session + capability | browser-local cast checks の観測 |
| GET    | `/sessions/:sessionId/finalizations/:finalizationId/artifacts/bundle`          | path session + capability | public bundle の認証済み取得     |
| GET    | `/sessions/:sessionId/finalizations/:finalizationId/artifacts/report`          | path session + capability | protected report の認証済み取得  |

### Active retained owner inspection / evidence

以下は、セッション所有者が検証用の証拠を取得するための route である。通常の画面遷移とは別に利用する。
取得には path session と capability が必要で、full-bulletin や private bitmap sidecar の無認証公開は行わない。

| Method | Path                                                                        | Auth scope                    | 主用途                              |
| ------ | --------------------------------------------------------------------------- | ----------------------------- | ----------------------------------- |
| GET    | `/sessions/:sessionId/bulletin`                                             | path session + capability     | bulletin commitments の owner 閲覧  |
| GET    | `/sessions/:sessionId/bulletin/consistency-proof`                           | path session + capability     | consistency proof                   |
| GET    | `/sessions/:sessionId/votes/:voteId/inclusion-proof`                        | path session + capability     | 許可された個票の inclusion proof    |
| GET    | `/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex` | path session + capability     | ユーザー票 index の bitmap proof    |
| GET    | `/sessions/:sessionId/bulletin/sth`                                         | same-origin path + capability | same-origin STH source              |
| GET    | `/sessions/:sessionId/finalizations/current/input-commitment`               | path session + capability     | 全保存票の `inputCommitment` を算出 |

### Internal-only

| Method | Path                                                                   | Lifecycle              | 現行 runtime contract                                                   |
| ------ | ---------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------- |
| POST   | `/internal/sessions/:sessionId/finalizations/:finalizationId/callback` | internal-operator-only | HMAC callback 用。通常 Lambda registration と browser contract から除外 |

## 共通仕様

### HTTP envelope と認証

- public non-artifact JSON endpoint の `Content-Type` は `application/json`。
- JSON 成功応答は `data` と `meta.requestId` を返す。集計作成前の current GET は `data: null`。
- エラー応答は
  `{ "error": { "code": "ERROR_CODE", "message": "...", "details": { "kind": "..." } }, "meta": { "requestId": "..." } }`。
  `details` は任意の strict tagged union（`validation`, `rateLimit`, `bodyLimit`,
  `verificationState`, `proofRange`）であり、HTTP status を JSON に重複させない。
- raw `bundle.zip`、protected report artifact の `verification.json`、internal finalize callback protocol は
  共通 envelope の明示的な例外。
- session resource route は path の `sessionId` を authority とし、
  `X-Session-Capability` のみ送る。public API に別の session identity header はない。
- capability の送信先は設定済み API の session route。target は同一 origin、artifact client は別 origin の API にも対応する。
  absolute HTTPS auditor URL には同一 origin でも capability や session header を送らない。

`POST /sessions`、`POST /sessions/:sessionId/votes`、
`POST /sessions/:sessionId/finalizations` の canonical UI field は
`turnstileToken`。API request schema は `cf-turnstile-response` と `cfTurnstileResponse` を受理しない。
本番での必須条件と bypass 可否は route admission control と runtime config に従う。
セッション作成の profile ごとの受付条件と主要応答は
[POST `/api/sessions`](#post-apisessions) にまとめる。

### AWS REST Gateway transport

本番 API は Regional REST API と内部の `live` stage を使用する。公開 `/api/...` path に
stage 名は含めない。投票、集計作成・取消、検証開始・観測の 5 POST body には、共通 request
schema から生成した Gateway model を適用する。セッション作成は body の省略を許容する。
Gateway の検査に加え、Hono でも runtime validation を行う。

Gateway の body 検査は capability/origin 認証より先に行われるため、body と認証の両方が
不正な request は `issues` のない `400 INVALID_REQUEST` となりうる。local Hono は自身の
admission 順序に従う。Gateway の `429` は `RATE_LIMITED`、integration の `504` は
`INTERNAL_ERROR` を返し、default error は元の status を保持する。Edge/AWS の `413` は
共通 JSON envelope でない場合がある。GatewayResponse の CORS は public body rejection
にだけ付け、OPTIONS と通常応答の CORS は Hono が所有する。

Lambda は REST `requestContext.extendedRequestId` を必須とし、`meta.requestId`、
`x-request-id`、access log はこの trusted value を共有する。client が上書きできる
`requestContext.requestId` や外部からの ID header は authority としない。
Gateway は binary media types を設定せず response streaming を使用する。JSON request は
検査可能な text のまま扱い、ZIP/Range の bytes は `Accept` の順序に依存しない。
artifact の読み出し上限と配布方法は
[Bundle と report の公開境界](#bundle-と-report-の公開境界) に従う。

### Method と再送

HEAD は `404` で GET handler の実行前に拒否する。public OPTIONS は CORS preflight として扱い、
internal callback には適用しない。405/Allow は提供しない。
セッション作成・投票・同期集計作成は `200`、非同期集計受付は `202` を使う。
投票の同一 opening 再送は元の receipt、異なる opening は `400 ALREADY_VOTED`、
vote ID 重複は `409 DUPLICATE_VOTE`。Location、ID指定集計GET、履歴resourceは提供しない。
取消は POST action であり、保存状態は failed/USER_CANCELLED。再取消・競合先が異なる状態を保存した場合は `409 FINALIZATION_NOT_CANCELLABLE`。
取消の async mode 判定は handler が所有し、route は通常の path/capability/body admission の後に渡す。

### 値と共通型

- `ScenarioId`: `S0 | S1 | S2 | S3 | S4 | S5`
- `VoteChoice`: `A | B | C | D | E`
- 時刻は epoch ms、report の `verified_at` は RFC 3339 文字列。数値の時刻、duration、tree size、vote index は非負の safe integer。
  external STH の `timestamp` と `treeSize` は非負整数であればよい。
  journal とその count/tally projection は `uint32`（`0..4294967295`）、journal の `treeSize` は正数。
- 整数 query/path 値は leading zero、符号、小数、指数表記のない10進文字列を受理し、
  safe integer と確認してから number に変換する。`0` の可否と追加上限は endpoint ごとに定める。
- `VerificationStatus`: `success | failed | dev_mode | not_run | running`
- `VerificationStepStatus`: `success | failed | running | not_run | pending`
- 通常の 32-byte hex: `0x` prefix 付き canonical value を返す。bitmap raw material は endpoint 個別仕様を使う。
- canonical 名: `bulletinRoot`, `treeSize`, `sthDigest`, `seenBitmapRoot`, `includedBitmapRoot`,
  `inputCommitment`, `verifiedTally`, `bulletinRootAtCast`
- `merkleRoot`, `rootAtTime` などの旧名を UI contract として受け付けない。
- `finalizationId` は create、current state、verification work、observation、bundle/report locator を
  一貫して識別する唯一の repository lifecycle ID。snake_case の event/message field は
  `finalization_id` とし、別の nested identity へ fallback しない。

```ts
type Tally = {
  counts: { A: number; B: number; C: number; D: number; E: number };
  totalVotes: number;
  tamperedCount?: number;
};

type InclusionProof = {
  leafIndex: number;
  treeSize: number;
  merklePath: string[];
  bulletinRootAtCast: string;
};

type VerificationStep = {
  id: 'cast_as_intended' | 'recorded_as_cast' | 'counted_as_recorded' | 'stark_verification';
  status: VerificationStepStatus;
  inputs: string[];
  error?: string;
};

type VerificationCheckBase = {
  id: VerificationCheckId;
  evidence: 'local' | 'public' | 'zk' | 'demo';
  inputs: string[];
  derivedFrom?: VerificationCheckId;
};

type VerificationCheck = VerificationCheckBase &
  (
    | { status: VerificationStepStatus; noteKey?: never }
    | { status: 'failed' | 'not_run'; noteKey: VerificationCheckNoteKey }
  );

type VerificationCheckNoteKey =
  | 'pages.verify.stepsCard.notes.myVoteIncluded.notPresented'
  | 'pages.verify.stepsCard.notes.myVoteIncluded.presentedButInvalid'
  | 'pages.verify.stepsCard.notes.myVoteIncluded.excluded'
  | 'pages.verify.stepsCard.notes.myVoteIncluded.missingReceipt'
  | 'pages.verify.stepsCard.notes.myVoteIncluded.proofUnavailable';
```

`Tally.totalVotes` は A–E の合計と一致する。`counts`、`totalVotes`、`tamperedCount` は
`uint32`。共通 `Tally` の `tamperedCount` は optional だが、finalization と verification の
`presentation.tally` では必須である。

`VerificationStep.inputs` は必須。`error` は failed step にだけ付けられる、省略可能な
空白だけではない文字列。
`noteKey` は `failed | not_run` check の説明用公開 i18n key である。

`VerificationCheckId` は次の 22 件。

- Cast-as-Intended:
  `cast_receipt_present`, `cast_choice_range`, `cast_random_format`, `cast_commitment_match`
- Recorded-as-Cast:
  `recorded_commitment_in_bulletin`, `recorded_index_in_range`, `recorded_root_at_cast_consistent`,
  `recorded_inclusion_proof`, `recorded_consistency_proof`, `recorded_sth_third_party`
- Counted-as-Recorded:
  `counted_input_sanity`, `counted_unique_indices`, `counted_unique_commitments`, `counted_tally_consistent`,
  `counted_missing_indices_zero`, `counted_expected_vs_tree_size`, `counted_election_manifest_consistent`,
  `counted_close_statement_consistent`, `counted_my_vote_included`, `counted_input_commitment_match`
- STARK Verification:
  `stark_image_id_match`, `stark_receipt_verify`

`verification.steps[].status` は stage の現在 required な checks から導出する。
required check が `failed`, `not_run`, `pending`, `running` の場合、完全な verified state にしてはならない。

### UI presentation-only state

次は API authority ではない。

- `proofBundleStatus`: authenticated bundle の UI download state から導出
- knowledge item の `isNew` / `addedAt`: browser 内の更新 metadata（表示アニメーションには使用しない）
- verification step/check の表示順と段階表示

verification observation POST も verdict authority ではない。browser-local cast checks を bounded
telemetry として server に伝えるだけで、送信成功/失敗によって UI の検証結果を変更しない。

## 横断ポリシー

### 集計状態と開始時刻

作成・取得・取消は、同じ strict な集計リソースを返す。共通項目は `finalizationId`、
`queuedAtMs`、`status`。未知のプロパティは拒否する。

| status      | 追加項目                                                       |
| ----------- | -------------------------------------------------------------- |
| `pending`   | なし                                                           |
| `running`   | `startedAtMs`                                                  |
| `succeeded` | `startedAtMs`, `completedAtMs`, `result`                       |
| `failed`    | `failedAtMs`, `error: { code, message }`, 任意の `startedAtMs` |
| `timeout`   | `timeoutAtMs`, 任意の `startedAtMs`                            |

- `queuedAtMs` は試行の ID とともに決まる epoch ms。非同期では pending の保存、入力の保存、SQS への送信に先立つ。
- `pending` は受付から Prover の開始許可まで。対象セッション・試行の開始を writer が許可し、
  `running` を保存してから Prover が入力を読み、証明を実行する。`startedAtMs` はその開始要求の時刻。
  ポーリングが `running` を見逃しても、成功時の時刻から経過を確認できる。
- UI は保存済み状態に応じて開始待ち・結果待ちを表示する。証明の実行時間や残り時間を算出しない。
- 容量待ちを使い切った試行は `failed`、`error.code = "PROVER_CAPACITY_WAIT_TIMEOUT"`。
  開始前のため `startedAtMs` は省略する。終端状態は固定され、やり直す場合は新しいセッションを開始する。
- internal prover/verification SQS message は numeric generation field を持たず、closed discriminator
  `recordType: "prover-work"` または `recordType: "verification-work"` を使う。

### Verification artifact authority と admission

- finalization resource では `result.authority.journal`、verification resource では optional include の
  `journal.value` が public journal の canonical authority。receipt との一致は、verifier が検証時に比較して確かめる（mock は対象外）。
- finalization resource の `result.presentation` と verification resource の `proofAuthority` にある
  `verifiedTally`, `bulletinRoot`, `treeSize`, `sthDigest`, bitmap roots, count fields,
  `inputCommitment` は journal からの response projection/mirror。
- persisted input-side authority は `publicInputArtifact`。private `input.json` を browser API で返さない。
- host claim は `result.authority.imageId` または `proofAuthority.imageId`、`journal.imageId` は
  comparison metadata。`result.presentation.verificationReport` または `verifierResult.report` が
  production success（`status="success"`, `dev_mode_receipt=false`）で、`expected_image_id` と
  `receipt_image_id` が一致する場合に、その `receipt_image_id` を proved identity と扱う。
  failed / dev-mode report の ImageID や report のない status だけでは production proof を示さない。
- `missingSlots` は guest に提示されなかった bulletin slot 数。
- `invalidPresentedSlots` は提示済み in-range slot のうち未計上の slot 数。
- `rejectedRecords` は reject された record 数であり、slot partition ではない。
- `excludedSlots = missingSlots + invalidPresentedSlots` を fail-closed 判定に使う。
- `excludedSlots > 0` は成功 verdict を許可しない。

finalization / verification response schema は object shape に加えて、次の相互整合性を
admission 時に検証する。矛盾する値を補正して成功 resource にしない。

- journal の count/slot partition と tally 合計、journal とその response mirror、存在する
  ImageID 同士を照合する。finalization の election manifest と close statement は同時に
  存在または省略し、存在時は自身の hash/digest と journal authority に整合する必要がある。
- report は terminal status と一致し、`not_run | running` に付けない。report の
  `expected_image_id` は host claim と一致し、success report は一致する
  `receipt_image_id` と `dev_mode_receipt=false` を持つ。failed report は ImageID mismatch
  自体を失敗証拠として保持できる。public report projection は private path を含まず、full
  report artifact の配布は下記の protected endpoint が担う。
- verification は全22 checks と全4 steps を canonical な順序・metadata・inputs で返す。
  公開証拠から評価できる check status、derived check とその source、stage status と
  presentation policy を相互照合する。`fullyVerifiedLabelEligible=true` には required
  checks の全成功、整合した proof/voter evidence、dev-mode や missing evidence の不在、
  `ready` な verified display が必要で、STARK status 単独では許可しない。
- voter evidence の ID、commitment、cast index/root、input commitment と proof authority の
  範囲・値を照合する。finalization の available voter evidence は CT inclusion proof 自体も
  検証し、verification resource も公開証拠に反する inclusion-success claim を拒否する。
- `scenarioId` / `scenarios`、claimed tally、tampered count、tamper summary、検出結果を
  journal の集計・除外情報と照合する。教育用の説明も矛盾した組み合わせを受理しない。

正確な admission 条件は `packages/api-contract/src/schemas/{finalizations,verification}.ts` と
`packages/verification/src/verification/verification-presentation-policy.ts` が所有する。

### Bot privacy と scenario evidence

- browser/CLI に bot の opening は返さない。verification GET も `botVotes`、bot の `random` を返さない。
- available 応答の `botVotesSummary` は S3/S4 で必須、他は省略。
- `affectedBotIds` は対象 bot の `bulletinIndex` 1件（通常1..63）の配列で、`tamperSummary.affectedBotIds` と一致する。
- `source` は `scenario_simulation`、`total` は 63。
- これらは教育シナリオ由来の privileged explanation であり、暗号学的 evidence ではない。

### Bundle と report の公開境界

- bundle/report は raw S3 URL に redirect せず、capability-checked endpoint が body を返す。
- public `bundle.zip` の required artifacts:
  `public-input.json`, `election-manifest.json`, `close-statement.json`, `receipt.json`, `journal.json`
- sync bundle は `metadata.json` を含み、`sth.json` と `consistency-proof.json` を optional で含みうる。
- public bundle に含めない:
  `input.json`, `verification.json`, `included-bitmap.json`, `seen-bitmap.json`
- protected `verification.json` は `/artifacts/report` からだけ取得する。
- completed ZIP は default-deny manifest に対する archive admission を通過したものだけを配布する。
- bundle は byte ranges をサポートする。4 MiB を超える bundle の range なし request は fail closed。
- report が 4 MiB を超える場合は fail closed。
- Lambda は上限付きの buffered read で artifact を取得し、report は保存された bytes を返す。
  [AWS REST Gateway transport](#aws-rest-gateway-transport) の streaming は、この読み出し上限や
  bundle の `206` / `416` 契約を変更しない。
- runtime は一つの artifact reader を明示的に選び、reader failure 時に別 backend へ fallback しない。

## Active UI endpoint details

### POST `/api/sessions`

新規セッションを作成する。

**Body**

```json
{
  "turnstileToken": "string"
}
```

空 body は `{}` に変換して object schema で検査する。受付条件は runtime profile に従う。

| Runtime profile / target              | セッション作成の受付条件                                                |
| ------------------------------------- | ----------------------------------------------------------------------- |
| local profiles                        | Turnstile bypass を許可し、token なしで作成可能                         |
| `target-aws-async` / develop          | origin 検証済みの operator-gated 経路で作成可能。Turnstile token は不要 |
| `target-aws-async` / main             | 公開作成を受け付ける。server-side Turnstile 検証が必須で bypass は不可  |
| `target-aws-async-quiesced` / develop | 新規作成を受け付けず、origin 検証後も `404 SESSION_NOT_FOUND`           |

target API は各 route の処理に先立ち、CloudFront の origin 検証 header
`X-Stark-Ballot-Origin-Verify` をサーバー側の期待値と照合する。欠落・不一致は
`403 SAME_ORIGIN_REQUIRED`。これは CloudFront から API への経路検証であり、browser が
送る session capability ではない。また、STH endpoint が別途行う `Origin` と
`Sec-Fetch-Site` の same-origin 検証とも別の条件である。

main の作成要求では `turnstileToken` を server-side Siteverify に送り、成功応答、
`action="session"`、設定された許可 hostname との一致を確認する。token 欠落、challenge
失敗、action または hostname の不一致は `403 CAPTCHA_FAILED` となり、セッションを作成しない。
これらの admission に加え、request schema、rate limit、セッション容量制限を通過すると
以下の `200` 応答を返す。

**Wire response 200**

```json
{
  "data": {
    "sessionId": "uuid",
    "electionId": "uuid",
    "electionConfigHash": "0x...",
    "logId": "string",
    "capabilityToken": "signed-token"
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

### POST `/api/sessions/:sessionId/votes`

ユーザー票と 63 件の Bot 票を保存し、Bot 票の保存完了を待って `200` とユーザー票の receipt を返す。
Bot 票の保存が失敗した場合は成功応答を返さず、ユーザー票だけが保存済みの場合もある。
通信失敗などで応答を受け取れない場合も含め、client は同じ opening（`vote` と `rand`）と
対応する `commitment` を保持して再送する。

同一 opening の再送では不足する Bot 票の保存を完了し、保存済みの元の receipt を返す。
並行する同一 opening の request も、ユーザー票を追加せず同じ receipt に収束する。
異なる opening は `400 ALREADY_VOTED` となる。再送も通常の認証・request validation・rate limit
を通過する必要がある。

**Headers**

- `X-Session-Capability`

session identity は path からだけ導出し、handler は別の identity source を参照しない。

**Body**

```json
{
  "vote": "A",
  "rand": "0x...",
  "commitment": "0x...",
  "turnstileToken": "string"
}
```

**Wire response 200**

```json
{
  "data": {
    "voteId": "uuid",
    "commitment": "0x...",
    "bulletinIndex": 0,
    "bulletinRootAtCast": "0x...",
    "castAtMs": 1730000000000
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

### GET `/api/sessions/:sessionId/progress`

**Headers**

- `X-Session-Capability`

session identity は path からだけ導出し、handler は別の identity source を参照しない。

**Wire response 200**

```json
{
  "data": {
    "count": 63,
    "total": 63,
    "completed": true,
    "userVoted": true,
    "finalized": false
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

handler は上記 5 field を返す。schema は `distribution`, `distributionKind`, `updatedAtMs`, `animationSeed` も
optional で許容するが、現行 handler の保証ではない。

### POST `/api/sessions/:sessionId/finalizations`

**Headers**

- `X-Session-Capability`

path の `sessionId` が authority であり、認証には `X-Session-Capability` だけを送る。セッションがなければ `404 SESSION_NOT_FOUND` を返す。

**Body**

```json
{
  "scenarioId": "S0",
  "turnstileToken": "string"
}
```

`scenarioId` は必須。改ざんなしでも `S0` を送る。複数 scenario の同時指定はしない。

**Wire response 202 (async)**

```json
{
  "data": {
    "finalizationId": "string",
    "status": "pending",
    "queuedAtMs": 1730000000000
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

非同期 POST は新規受付で `pending` を返す。既存の試行が成立していれば、その状態を 202 で返す。成功時は同じ試行の正規の結果を必要とする。

**Wire response 200 (sync)**

```json
{
  "data": {
    "finalizationId": "string",
    "status": "succeeded",
    "queuedAtMs": 1730000000000,
    "startedAtMs": 1730000000100,
    "completedAtMs": 1730000000200,
    "result": {
      "authority": {
        "imageId": "0x...",
        "journal": {
          "electionId": "uuid",
          "electionConfigHash": "0x...",
          "methodVersion": 15,
          "bulletinRoot": "0x...",
          "treeSize": 64,
          "totalExpected": 64,
          "sthDigest": "0x...",
          "verifiedTally": [13, 12, 14, 11, 14],
          "totalVotes": 64,
          "validVotes": 64,
          "invalidVotes": 0,
          "seenIndicesCount": 64,
          "missingSlots": 0,
          "invalidPresentedSlots": 0,
          "rejectedRecords": 0,
          "seenBitmapRoot": "0x...",
          "includedBitmapRoot": "0x...",
          "excludedSlots": 0,
          "inputCommitment": "0x..."
        }
      },
      "presentation": {
        "tally": {
          "counts": { "A": 13, "B": 12, "C": 14, "D": 11, "E": 14 },
          "totalVotes": 64,
          "tamperedCount": 0
        },
        "verifiedTally": [13, 12, 14, 11, 14],
        "tamperDetected": false,
        "scenarios": [],
        "bulletinRoot": "0x...",
        "missingSlots": 0,
        "invalidPresentedSlots": 0,
        "rejectedRecords": 0,
        "totalExpected": 64,
        "treeSize": 64,
        "excludedSlots": 0,
        "sthDigest": "0x...",
        "seenBitmapRoot": "0x...",
        "includedBitmapRoot": "0x...",
        "inputCommitment": "0x...",
        "seenIndicesCount": 64,
        "verificationStatus": "success",
        "verificationReport": {
          "status": "success",
          "verifier_version": "example",
          "verified_at": "2024-10-27T03:33:20Z",
          "duration_ms": 100,
          "expected_image_id": "0x...",
          "receipt_image_id": "0x...",
          "dev_mode_receipt": false
        }
      },
      "voterEvidence": {
        "state": "available",
        "voteReceipt": {
          "voteId": "uuid",
          "commitment": "0x...",
          "bulletinIndex": 0,
          "bulletinRootAtCast": "0x...",
          "castAtMs": 1730000000000,
          "inputCommitment": "0x..."
        },
        "userVote": {
          "commitment": "0x...",
          "voteId": "uuid",
          "proof": {
            "leafIndex": 0,
            "treeSize": 1,
            "merklePath": [],
            "bulletinRootAtCast": "0x..."
          }
        }
      },
      "artifactAvailability": {
        "bundle": "available",
        "report": "available",
        "includedBitmap": "available",
        "seenBitmap": "available"
      }
    }
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

sync `200` と async `202` は同じ strict `FinalizationResource` union を返す。
`result` は `authority`、derived `presentation`、discriminated
`voterEvidence`、`artifactAvailability` の四 partition であり、古い flat result shape は受理しない。
`journal` は current public journal 全体である。
この例の UUID/hex は説明用 placeholder。cast proof は user vote だけがある tree size 1 の
snapshot、journal はその後の64票の final tree を表す。

- `presentation.scenarios` は S0 なら `[]`、それ以外は S1–S5 のいずれか一つ。
- `voterEvidence.state="available"` は journal と一致する `voteReceipt.inputCommitment` を
  必須とする。`verification-gated` branch は receipt/proof を含まない。
- `artifactAvailability.report` は public report の存在と一致する。failed status では sanitizer
  が public report を省略しても protected artifact が available の場合がある。
- `seenBitmap="available"` は `includedBitmap="available"` を必要とする。bundle と bitmap の
  配布可否はそれぞれの artifact availability で判断する。

### POST `/api/sessions/:sessionId/finalizations/:finalizationId/cancel`

進行中の async finalization を user request として失敗状態へ遷移させる。

**Headers**

- `X-Session-Capability`

path の `sessionId` が authority である。

**Body**

```json
{
  "reason": "Cancelled by user request"
}
```

- `finalizationId` は path authority であり、body に重複させない。
- `reason` は optional、最大 256（UTF-16 code unit 数）。
- async mode が有効で、現在の state が `pending | running`、path の finalization ID が一致する場合だけ受け付ける。保存された状態がこの要求の取消（同じ理由と `failedAtMs`）である場合だけ `200`、それ以外は `409`。セッションがなければ `404 SESSION_NOT_FOUND`。

**Wire response 200**

```json
{
  "data": {
    "status": "failed",
    "finalizationId": "string",
    "queuedAtMs": 1730000000000,
    "startedAtMs": 1730000020000,
    "failedAtMs": 1730000030000,
    "error": {
      "code": "USER_CANCELLED",
      "message": "Cancelled by user request"
    }
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

### GET `/api/sessions/:sessionId/finalizations/current`

**Headers**

- `X-Session-Capability`

path の `sessionId` が authority である。

**Wire response 200**

```json
{
  "data": {
    "status": "running",
    "finalizationId": "string",
    "queuedAtMs": 1730000000000,
    "startedAtMs": 1730000020000
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

- `data` は `pending | running | succeeded | failed | timeout` の `FinalizationResource` または `null`。
- succeeded resource は create response と同じ partitioned `result` を返す。
- unsupported/corrupt current artifact は standard fail-closed error envelope になる。
- GET は保存済みの current state だけを返し、実行基盤の照会・状態更新を行わない。
  保存できなかった failed/timeout を表示用に投影しない。保存状態を検証できなければ fail closed。
- AWS の未記録 outcome と dispatch timeout は、閲覧とは独立した定期 writer が照合する。休止中の開発環境では、この定期実行は止まる。
  詳細は [集計照合](../architecture/context-map.md#finalization-reconciliation) を参照。

### GET `/api/sessions/:sessionId/finalizations/:finalizationId/verification?include=journal`

path で指定した current finalization の strict verification resource を返す。

**Headers**

- `X-Session-Capability`

`sessionId` と `finalizationId` は path だけが authority である。

**Query**

- 未指定: `journal = { "representation": "omitted" }`
- `include=journal`: `journal = { "representation": "included", "value": { ... } }`

読み取りに成功した場合だけ `200` と `availability="available"` を返す。

| 読み取り結果                         | HTTP | エラーコード                    |
| ------------------------------------ | ---- | ------------------------------- |
| 指定した集計 ID が現在の集計と異なる | 404  | `VERIFICATION_NOT_FOUND`        |
| 保存済みの集計・検証証跡が不正       | 500  | `INVALID_FINALIZATION_ARTIFACT` |
| 自票がない                           | 400  | `USER_NOT_VOTED`                |

古い集計 ID の応答には `Cache-Control: no-store` を付ける。内部の理由はログに記録する。読み取り時に作り直した包含証明が投票時の記録と合わない場合は、`200` のまま `voterEvidence.availability="unavailable"` を返す。保存された集計レコード自体を読み込めない場合は `500 INTERNAL_ERROR` を返す。
UI は古い集計 ID を取得不可、不正な証跡や受理できない応答を破損として扱い、検証の成功表示を解除する。

**Wire response 200（`verification.steps` / `checks` の配列要素のみ抜粋）**

```json
{
  "data": {
    "availability": "available",
    "finalizationId": "string",
    "proofAuthority": {
      "electionId": "uuid",
      "electionConfigHash": "0x...",
      "logId": "0x...",
      "bulletinRoot": "0x...",
      "imageId": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "verifiedTally": [13, 12, 14, 11, 14],
      "missingSlots": 0,
      "invalidPresentedSlots": 0,
      "rejectedRecords": 0,
      "totalExpected": 64,
      "treeSize": 64,
      "excludedSlots": 0,
      "sthDigest": "0x...",
      "seenBitmapRoot": "0x...",
      "includedBitmapRoot": "0x...",
      "inputCommitment": "0x...",
      "seenIndicesCount": 64
    },
    "presentation": {
      "tally": {
        "counts": { "A": 13, "B": 12, "C": 14, "D": 11, "E": 14 },
        "totalVotes": 64,
        "tamperedCount": 0
      },
      "scenarioId": "S0",
      "tamperDetected": false,
      "policy": {
        "summary": { "status": "missing_evidence", "tone": "warning" },
        "stageStatuses": {
          "cast_as_intended": "not_run",
          "recorded_as_cast": "success",
          "counted_as_recorded": "success",
          "stark_verification": "success"
        },
        "evidenceFullyVerified": false,
        "fullyVerifiedLabelEligible": false,
        "display": {
          "readiness": "ready",
          "source": "summary",
          "status": "warning",
          "renderedStatus": "warning"
        },
        "publishedTallyMismatch": false,
        "devModeEvidence": false,
        "missingEvidence": true
      }
    },
    "verifierResult": {
      "status": "success",
      "report": {
        "status": "success",
        "verifier_version": "example",
        "verified_at": "2024-10-27T03:33:20Z",
        "duration_ms": 100,
        "expected_image_id": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "receipt_image_id": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "dev_mode_receipt": false
      }
    },
    "verification": {
      "steps": [
        {
          "id": "cast_as_intended",
          "status": "not_run",
          "inputs": ["user.voteId", "user.commitment", "user.choice", "user.random", "electionId"]
        }
      ],
      "checks": [
        {
          "id": "cast_receipt_present",
          "status": "not_run",
          "evidence": "local",
          "inputs": ["user.voteId", "user.commitment"]
        }
      ]
    },
    "voterEvidence": {
      "availability": "available",
      "voteReceipt": {
        "voteId": "uuid",
        "commitment": "0x...",
        "bulletinIndex": 0,
        "bulletinRootAtCast": "0x...",
        "castAtMs": 1730000000000,
        "inputCommitment": "0x..."
      },
      "userVote": {
        "commitment": "0x...",
        "voteId": "uuid",
        "proof": {
          "leafIndex": 0,
          "treeSize": 1,
          "merklePath": [],
          "bulletinRootAtCast": "0x..."
        }
      }
    },
    "journal": { "representation": "omitted" }
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

- 実際の response は全22 checks と全4 steps を返す。上記配列は構造の説明用抜粋であり、
  このままでは complete inventory の admission を通過しない。
- 例の ImageID は説明用であり、実際の guest mapping を示さない。STARK stage の成功には
  `proofAuthority.imageId` と整合する上記の public report が必要で、status だけでは成功にならない。
- server projection では Cast-as-Intended は client-side authority のため `not_run`。
- browser は shared local-cast evaluator で opening を検査し、保存した cast record（`voteId` / `bulletinIndex` / `bulletinRootAtCast`）を receipt と比較する。両方の結果を server checks に重ねて shared presentation policy を再評価する。
- `userVote.vote` と `userVote.random` は返さない。
- exact proof がない場合は `voterEvidence.availability="unavailable"` と reason を返し、関連 check
  を fail closed にする。
- available branch の `voteReceipt.inputCommitment` は必須。unavailable branch の
  `reason="vote_id_unavailable"` は `userVote.commitment` のみ、
  `reason="exact_proof_unavailable"` はそれに加えて `userVote.voteId` を必須とし、receipt/proof
  を含まない。
- `proofAuthority`, `presentation`, `verifierResult`, `verification`, `voterEvidence`, `journal` は
  available branch の required group。flat compatibility field は受理しない。

### POST `/api/sessions/:sessionId/finalizations/:finalizationId/verification`

STARK receipt verification を開始するか、同一 finalization の現在状態を返す。

**Headers**

- `X-Session-Capability`

session/finalization identity は path のみ。body への identity fallback はない。

**Body**

```json
{}
```

**Wire response 202（新規開始）**

```json
{
  "data": {
    "verificationStatus": "running",
    "finalizationId": "string",
    "estimatedDurationMs": 4000,
    "idempotent": false
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

- running/terminal の再送は `idempotent=true`。AWS では running で送信記録がなければ enqueue する。
- `estimatedDurationMs` は UI estimate。
- 現在の集計の成功結果は必須。bundle locator と expected ImageID は検証の開始・再開時のみ確認する。

terminal な `success | failed | dev_mode` は `200`。`202` は処理受付であり Verified を意味しない。
形式が正しい古い finalization ID は `409 FINALIZATION_NOT_CURRENT`。
古い ID の検証 GET は `404 VERIFICATION_NOT_FOUND`、artifact GET は `404`、observation POST は `409 VERIFICATION_OBSERVATION_CONFLICT`。

### POST `/api/sessions/:sessionId/finalizations/:finalizationId/verification/observations`

browser が local vote opening から評価した 4 件の Cast-as-Intended status を、現在の finalization に
一度だけ紐付ける。これは privacy-safe bounded observation であり、server-side checks や UI verdict の authority ではない。

**Headers**

- `X-Session-Capability`
- `Content-Type: application/json`

session/finalization identity は path のみである。

**Body**

```json
{
  "castChecks": {
    "cast_receipt_present": "success",
    "cast_choice_range": "success",
    "cast_random_format": "success",
    "cast_commitment_match": "success"
  }
}
```

- 4 key はすべて必須。
- 各 status は `success | failed | not_run`。
- path の `finalizationId` は `[A-Za-z0-9-]+` に一致する safe single path segment。
- path identity は現在の finalized result と一致し、server verification が
  `success | failed | dev_mode` の terminal state でなければならない。
- 最初の valid observation を durable に記録する。
- 同じ fingerprint の再送は idempotent。
- 集計の成功前は `400 SESSION_NOT_FINALIZED`。成功後の stale ID、検証未終了、異なる内容の再送は `409 VERIFICATION_OBSERVATION_CONFLICT`。

**Wire response 200**

```json
{
  "data": {
    "status": "recorded"
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

`status` は `recorded | idempotent`。

UI は sequence 完了後、pending check がなく、server payload が検証済みで STARK 検証状態が terminal なら best-effort で送る。
送信失敗は表示 verdict に影響しない。vote opening は送らない。

検証時に自票がなければ `USER_NOT_VOTED`。

### GET finalization artifact bundle / report

- `/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/bundle`
- `/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report`

**Headers**

- `X-Session-Capability`

path の session/finalization identity と finalized result の authority が一致する必要がある。
bundle は `200` または valid range に対する `206`。invalid range は `416`。
content と privacy boundary は「Bundle と report の公開境界」に従う。

## Retained owner-inspection endpoint details

### GET `/api/sessions/:sessionId/bulletin?offset=&limit=`

**Headers**

- `X-Session-Capability`

**Wire response 200（最終ページ、`rootHistory` は末尾1件を抜粋）**

```json
{
  "data": {
    "commitments": ["0x..."],
    "bulletinRoot": "0x...",
    "treeSize": 64,
    "generatedAtMs": 1730000000000,
    "rootHistory": [
      {
        "recordedAtMs": 1730000000000,
        "treeSize": 64,
        "bulletinRoot": "0x..."
      }
    ]
  },
  "meta": {
    "requestId": "trusted-request-id",
    "page": { "nextOffset": null, "hasMore": false }
  }
}
```

- `offset` は共通の整数 wire 規則に従う non-negative safe integer。
- `limit` は positive integer、最大 1000。
- paging 指定時のみ `meta.page` を返す。`hasMore=true` なら `nextOffset` は次の index、末尾なら `null`。
- commitments は index 順の slice。root/tree size は全体の値で、`rootHistory` は1票につき1件を全件返す。

### GET `/api/sessions/:sessionId/votes/:voteId/inclusion-proof`

**Headers**

- `X-Session-Capability`

finalized session で、次の vote ID だけ取得できる。

- session user 自身の vote ID
- S3/S4 で `affectedBotIds` に含まれる bot index に対応する vote ID

S5 では bot vote はすべて対象外。S3/S4 でも `affectedBotIds` にない bot vote は対象外。
非許可 ID は `VOTE_NOT_FOUND`。
exact CT material がない場合の public error code は `VERIFICATION_FAILED`。内部の
`CT_PROOF_UNAVAILABLE` reason は public `details` として公開しない。

**Wire response 200**

```json
{
  "data": {
    "voteId": "uuid",
    "proof": {
      "leafIndex": 0,
      "treeSize": 1,
      "merklePath": [],
      "bulletinRootAtCast": "0x..."
    }
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

### GET `/api/sessions/:sessionId/bulletin/consistency-proof?fromTreeSize=&toTreeSize=`

**Headers**

- `X-Session-Capability`

両 query は共通の整数 wire 規則に従い、`0 <= fromTreeSize <= toTreeSize <= currentTreeSize` を満たす。

**Wire response 200（`proofNodes` を抜粋）**

```json
{
  "data": {
    "fromTreeSize": 12,
    "toTreeSize": 64,
    "rootAtFromTreeSize": "0x...",
    "rootAtToTreeSize": "0x...",
    "proofNodes": ["0x..."],
    "generatedAtMs": 1730000000000
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

`proofNodes` は12→64で5件、`fromTreeSize=0` または `fromTreeSize=toTreeSize` で空配列。`fromTreeSize=1` では、先頭の要素が 2 番目の葉そのもの（ハッシュ前の 32 byte）になり、RFC 6962 の表現と異なる。
`oldSubtreeHashes` / `appendSubtreeHashes` は任意の debug metadata。client は正規化済みの `rootAtFromTreeSize`, `rootAtToTreeSize`, `proofNodes` で検証する。`fromTreeSize=0` の応答は検証の対象外で、付属の verifier はサイズの異なる空の証明を拒否する。

### GET `/api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex`

**Headers**

- `X-Session-Capability`

**Path**

- `voteIndex`: 共通の整数 wire 規則に従う non-negative safe integer。
  `session.voting.userParticipation` の `status` が `cast` で、その `voteIndex` と一致する場合のみ許可。
- `kind`: required `included | seen`

他の index は `INVALID_BITMAP_PROOF_REQUEST`。1票1葉で、対象の value と独立した nonce を開示する。seed と他票の nonce は非公開。

**Wire response 200（`auditPath` を抜粋）**

```json
{
  "data": {
    "leaf": { "value": true, "nonce": "00ff..." },
    "auditPath": [{ "hash": "aabb...", "position": "right" }]
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

- `leaf.value` は boolean。`leaf.nonce` と `auditPath[].hash` は `0x` なし 64-char hex。
- `position` は `left | right`。64票の index 0 では全6件が `right`。
- server は raw proof material を返す。client は要求 kind / voteIndex と認証済み treeSize / root に対し leaf と proof path を検証する。旧チャンク応答は受け入れない。
- response は private cache、ETag、`Vary: X-Session-Capability` を使う。matching
  `If-None-Match` には同じ cache header と空 body の `304` を返す。

### GET `/api/sessions/:sessionId/bulletin/sth`

same-origin STH source。static browser configuration では concrete session ID ではなく exact
template `/api/sessions/:sessionId/bulletin/sth` を使用し、API composition が typed path builder で
current session に解決する。optional query は `auditorId` のみ。

**Headers**

- `X-Session-Capability`

**Constraints**

- finalized/current artifact が必要。
- `Origin` が request URL の origin と異なる場合は `403 SAME_ORIGIN_REQUIRED`。
- `Sec-Fetch-Site` が存在する場合、`same-origin | none` 以外は `403 SAME_ORIGIN_REQUIRED`。
- absolute HTTPS auditor source は origin にかかわらず source 自身を external request として取得し、
  session capability や repository-specific session header を転送しない。

**Wire response 200**

```json
{
  "data": {
    "sth": {
      "sthDigest": "0x...",
      "bulletinRoot": "0x...",
      "treeSize": 64,
      "timestamp": 1730000000000,
      "logId": "0x..."
    }
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

`timestamp` は `session.voting.lastActivityMs`。
未 finalized はこの endpoint 固有の `404 SESSION_NOT_FINALIZED`。

External auditor response は flat canonical record
`{ "sthDigest": "...", "bulletinRoot"?: "...", "treeSize"?: 64, "timestamp"?: ..., "logId"?: "..." }`
だけを受理する。same-origin envelope、`digest` / `root` / `log_id` alias、その他の fallback shape は
external source では受理しない。

### GET `/api/sessions/:sessionId/finalizations/current/input-commitment`

集計後の保存票全件から `inputCommitment` だけを返す。除外時は prover 入力の hash と異なる。

**Headers**

- `X-Session-Capability`

query は受理しない。`sessionId` は path authority であり、private-input selector や
compatibility parser は存在しない。

**Wire response 200**

```json
{
  "data": {
    "inputCommitment": "0x..."
  },
  "meta": { "requestId": "trusted-request-id" }
}
```

## Scenario ID mapping

UI は内部 ID をラベルとして表示する必要はないが、
`POST /api/sessions/:sessionId/finalizations` には次を送る。

| ID  | 教育シナリオ                   |
| --- | ------------------------------ |
| S0  | 改ざんなし                     |
| S1  | ユーザー票の除外               |
| S2  | ユーザーに関する発表結果改ざん |
| S3  | Bot 票の除外                   |
| S4  | Bot に関する発表結果改ざん     |
| S5  | ランダムに選んだ一票の除外     |

S2/S4 は claimed tally の教育用改ざんであり、zkVM input、journal、receipt は正しい集計を保持する。
