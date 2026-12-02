# エンドポイント一覧

セッション作成から証拠の取得まで、ブラウザと CLI が呼び出す API の要求・応答をまとめます。すべてのパスは `/api` で始まります。対象はサーバーの API で、`pnpm dev` のブラウザ内 mock は応答の一部を簡略化しています。

## API 一覧

| メソッド | パス                                                                                                                                                                | 主用途                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `POST`   | [`/api/sessions`](#post-apisessions)                                                                                                                                | セッション作成             |
| `POST`   | [`/api/sessions/:sessionId/votes`](#post-apisessionssessionidvotes)                                                                                                 | 投票送信                   |
| `GET`    | [`/api/sessions/:sessionId/progress`](#get-apisessionssessionidprogress)                                                                                            | ボット投票進捗             |
| `POST`   | [`/api/sessions/:sessionId/finalizations`](#post-apisessionssessionidfinalizations)                                                                                 | 集計/証明生成              |
| `GET`    | [`/api/sessions/:sessionId/finalizations/current`](#get-apisessionssessionidfinalizationscurrent)                                                                   | 現在の集計を取得           |
| `POST`   | [`/api/sessions/:sessionId/finalizations/:finalizationId/cancel`](#post-apisessionssessionidfinalizationsfinalizationidcancel)                                      | 非同期集計キャンセル       |
| `GET`    | [`/api/sessions/:sessionId/finalizations/:finalizationId/verification`](#get-apisessionssessionidfinalizationsfinalizationidverification)                           | 検証データ取得             |
| `POST`   | [`/api/sessions/:sessionId/finalizations/:finalizationId/verification`](#post-apisessionssessionidfinalizationsfinalizationidverification)                          | STARK 検証実行             |
| `POST`   | [`/api/sessions/:sessionId/finalizations/:finalizationId/verification/observations`](#post-apisessionssessionidfinalizationsfinalizationidverificationobservations) | ブラウザの Cast 観測を記録 |
| `GET`    | [`/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/bundle`](#get-apisessionssessionidfinalizationsfinalizationidartifactsbundle)                    | バンドル ZIP 取得          |
| `GET`    | [`/api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report`](#get-apisessionssessionidfinalizationsfinalizationidartifactsreport)                    | 検証レポート取得           |
| `GET`    | [`/api/sessions/:sessionId/bulletin`](#get-apisessionssessionidbulletin)                                                                                            | 掲示板の確認               |
| `GET`    | [`/api/sessions/:sessionId/bulletin/consistency-proof`](#get-apisessionssessionidbulletinconsistency-proof)                                                         | 整合性証明                 |
| `GET`    | [`/api/sessions/:sessionId/votes/:voteId/inclusion-proof`](#get-apisessionssessionidvotesvoteidinclusion-proof)                                                     | 投票包含証明               |
| `GET`    | [`/api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex`](#get-apisessionssessionidfinalizationscurrentbitmap-proofskindvoteindex)          | ビットマップの証明材料     |
| `GET`    | [`/api/sessions/:sessionId/bulletin/sth`](#get-apisessionssessionidbulletinsth)                                                                                     | STH スナップショット       |
| `GET`    | [`/api/sessions/:sessionId/finalizations/current/input-commitment`](#get-apisessionssessionidfinalizationscurrentinput-commitment)                                  | 入力コミットメント         |

## 共通仕様

HEAD は GET 処理前に `404` で拒否します。

### セッション capability

`POST /api/sessions` 以外の API は、次の組み合わせでセッションの所有者を特定します。

- `sessionId`: URL のパスパラメーター
- `X-Session-Capability`: 必須ヘッダー

集計 ID を含む URL では、`finalizationId` も現在の集計と照合します。

セッション認証の共通エラーは次のとおりです。

- `SESSION_CAPABILITY_REQUIRED` (`401`)
- `SESSION_CAPABILITY_INVALID` (`401`)
- `SESSION_CAPABILITY_EXPIRED` (`401`)
- `SESSION_NOT_FOUND` (`404`; セッションを読み取る API。休止中の開発環境では `POST /api/sessions` も返す)

### JSON の成功応答

JSON の成功応答は、結果を `data`、要求 ID を `meta` に入れます。ファイル取得 API は、そのファイルの本文を直接返します。

```json
{
  "data": {},
  "meta": {
    "requestId": "request-id"
  }
}
```

スキーマにない追加フィールドは受理しません。掲示板のページ情報だけは、ページを指定した要求時に
`meta.page` として追加されます。

### JSON のエラー応答

公開 API の標準エラーは次の形です。HTTP ステータスは本文に含めません。

```json
{
  "error": {
    "code": "INVALID_REQUEST",
    "message": "Invalid request",
    "details": {
      "kind": "validation",
      "issues": {
        "formErrors": [],
        "fieldErrors": {}
      }
    }
  },
  "meta": {
    "requestId": "request-id"
  }
}
```

`details` は任意で、公開スキーマが許可する種類の詳細情報だけを返します。すべての API に共通し得る
エラーは `INVALID_REQUEST` (`400`)、AWS 上のオリジン検証の `SAME_ORIGIN_REQUIRED` (`403`)、
ハンドラー内の予期しない失敗に対する `INTERNAL_ERROR` (`500`) です。

AWS の API Gateway は、レート制限時に `RATE_LIMITED` (`429`)、バックエンド連携の失敗・
タイムアウト時に `INTERNAL_ERROR` (`504`) を返します。

### 数値のクエリー・パスパラメーター

掲示板の `offset`、整合性証明の `fromTreeSize` / `toTreeSize`、ビットマップ証明の
`voteIndex` は、`0..Number.MAX_SAFE_INTEGER`（9,007,199,254,740,991）の10進整数文字列を
受理します。`0` 自体を除く先頭ゼロ、符号、指数表記、小数、範囲超過は拒否し、丸めません。
掲示板の `limit` は先頭ゼロのない10進整数文字列で `1..1000` に限定します。

### ボディサイズ、Turnstile、レート制限

JSON 本文を持つ API は `API_REQUEST_BODY_LIMIT_BYTES`（既定 16 KiB）の対象で、超過時は
`PAYLOAD_TOO_LARGE` (`413`) を返します。AWS では、API Gateway が本文のモデル検査で `INVALID_REQUEST` (`400`) を先に返す場合があります。サイズ超過を CloudFront や API Gateway が先に拒否した場合、`413` の本文は上の JSON 形式ではないことがあります。

| API                                  | Turnstile         | アプリ内のレート制限                                 |
| ------------------------------------ | ----------------- | ---------------------------------------------------- |
| `POST /api/sessions`                 | `session` action  | クライアント IP 単位                                 |
| `POST .../votes`                     | `vote` action     | クライアント IP 単位                                 |
| `POST .../finalizations`             | `finalize` action | クライアント IP 単位と、全体の日次・時間単位の上限   |
| `POST .../cancel`                    | なし              | クライアント IP 単位                                 |
| `POST .../verification`              | なし              | クライアント IP 単位と、全体の日次・時間単位の上限   |
| `POST .../verification/observations` | なし              | 専用制限なし。API Gateway の既定の呼び出し制限を使用 |

ローカルでメモリ上のレート制限ストアを使うプロファイルでは、集計・検証の上記カウンター検査を省略します。

Turnstile のトークンは本文の `turnstileToken` に置きます。検証に失敗すると `CAPTCHA_FAILED` (`403`) です。Turnstile の検証サービス自体がエラーを返した場合は、同じコードをそのステータス（たとえば `502`）で返します。AWS の main では、表で action を示した三つの API で検査を必須とします。AWS の develop では、運用者用の入口制限を通った要求に限り省略します。
[ローカルの四つのプロファイル](../aws/runtime-boundary.md#実行プロファイル)では Turnstile を省略します。

## セッションと投票

### `POST /api/sessions`

新規セッションと capability token を発行します。

要求本文:

- `turnstileToken`（環境により必須）
- 本文省略時は空オブジェクトとして扱います

応答 (`200`) の `data`:

- `sessionId`
- `electionId`
- `electionConfigHash`
- `logId`
- `capabilityToken`

主な固有エラー:

- `CAPTCHA_FAILED` (`403`)
- `GLOBAL_LIMIT_EXCEEDED` (`503`)
- `SESSION_LIMIT_EXCEEDED` (`503`)

### `POST /api/sessions/:sessionId/votes`

ユーザー投票を保存し、ボット63票の保存完了を待って投票レシートを返します。
同一セッションで同じ選択・乱数・コミットメントを再送すると、未完了のボット処理を再開し、
保存済みの票 ID・投票時刻・投票時ルートを返します。別の投票内容への変更は `ALREADY_VOTED` で拒否します。
集計開始後の同一投票の再送はレシートの取得だけを行い、票を追加しません。

通信切断や `INTERNAL_ERROR` (`500`) のあとも、投票が保存されている場合があります。
同じ投票内容を保持して再試行してください。認証・レート制限・環境ごとの Turnstile 検証は再送にも適用されます。
この復旧は、再試行を受けたときに行います。

要求本文:

- `commitment`: 32 バイトの16進文字列
- `vote`: `A` / `B` / `C` / `D` / `E`
- `rand`: 32 バイトの16進文字列
- `turnstileToken`（環境により必須）

応答 (`200`) の `data`:

- `voteId`
- `commitment`
- `bulletinIndex`
- `bulletinRootAtCast`
- `castAtMs`

主な固有エラー:

- `CAPTCHA_FAILED` (`403`)
- `ALREADY_VOTED` (`400`)
- `SESSION_FINALIZED` (`400`)
- `INVALID_COMMITMENT` (`400`)
- `DUPLICATE_VOTE` (`409`)
- `GLOBAL_LIMIT_EXCEEDED` (`503`)

### `GET /api/sessions/:sessionId/progress`

投票進捗を返します。

応答 (`200`) の `data`:

- `count`
- `total`
- `completed`
- `userVoted`
- `finalized`
- `distribution`（任意。`A`-`E` のシミュレーション上の票数）
- `distributionKind`（任意。存在する場合は `simulated`）
- `updatedAtMs`（任意）
- `animationSeed`（任意）

## Finalization API

### Finalization resource

集計の作成・現在状態の取得・キャンセルは、同じ集計リソース形式で返します。共通フィールドは次のとおりです。

- `finalizationId`
- `status`: `pending` / `running` / `succeeded` / `failed` / `timeout`
- `queuedAtMs`

`status` ごとの追加フィールド:

| status      | 追加フィールド                                                     |
| ----------- | ------------------------------------------------------------------ |
| `pending`   | なし                                                               |
| `running`   | `startedAtMs`                                                      |
| `succeeded` | `startedAtMs`, `completedAtMs`, `result`                           |
| `failed`    | `startedAtMs`（任意）, `failedAtMs`, `error.code`, `error.message` |
| `timeout`   | `startedAtMs`（任意）, `timeoutAtMs`                               |

容量待ちを使い切ると `failed` となり、`error.code` は `PROVER_CAPACITY_WAIT_TIMEOUT` です。開始前のため `startedAtMs` は付きません。やり直す場合は新しいセッションを作成します。

`succeeded` の `result` は、証明に結び付く値、画面表示、投票者の証拠、ファイル取得の可否に分かれます。

- `authority`: `imageId`, `journal` と、任意の `receipt`、任意の `electionManifest` と `closeStatement` の組（二つは必ずそろえる）
- `presentation`: 得票数、ビットマップルート、入力コミットメント、検証状態などの表示用データ
- `voterEvidence`: `state=available` または `state=verification-gated`
- `artifactAvailability`: `bundle`, `report`, `includedBitmap`, `seenBitmap` ごとの
  `available` / `unavailable`。ビットマップの `available` は、検査済みの非公開ビットマップが、成功した集計とともに保存されていることを示す

スキーマは、ジャーナルと表示用データに重複する値、Image ID、公開監査ファイル、レポートと状態、投票者の証拠、シナリオ、ファイル取得可否の整合性を検査します。表示の得票数と証明の得票数が違う場合は、改ざんシナリオの証拠として保持できます。ただし、シナリオや検証結果の説明もその差と一致している必要があります。

### `POST /api/sessions/:sessionId/finalizations`

集計と証明生成を開始します。

要求本文:

- `scenarioId`: `S0`-`S5`
- `turnstileToken`（環境により必須）

応答:

- `200`: 同期処理後の集計リソース
- `202`: 受け付けた非同期集計のリソース

同期完了は `succeeded`、新規の非同期受付は `pending` です。既存の非同期試行がある場合は、成功済みのものを含めて、その状態を `202` で返します。同期処理では、完了後の再要求は `SESSION_ALREADY_FINALIZED` です。成功時の結果は同じ集計 ID に結び付きます。

主な固有エラー:

- `CAPTCHA_FAILED` (`403`)
- `USER_NOT_VOTED` (`400`)
- `VOTING_NOT_COMPLETE` (`400`)
- `SESSION_ALREADY_FINALIZED` (`400`)
- `INVALID_IMAGE_ID` (`400`)
- `VERIFICATION_FAILED` (`400`)
- `ZKVM_RATE_LIMIT_EXCEEDED` (`429`)
- `GLOBAL_LIMIT_EXCEEDED` (`503`)
- `INVALID_FINALIZATION_ARTIFACT` (`500`)

### `GET /api/sessions/:sessionId/finalizations/current`

現在の保存済み集計を返します。まだ集計がない場合も成功応答となり、`data` は `null` です。存在する場合は上記の集計リソースを返します。

AWS の失敗・timeout の照合は、定期的に起動する writer が担います（休止中の開発環境では停止します）。
GET は、保存済みの状態だけを返します。

### `POST /api/sessions/:sessionId/finalizations/:finalizationId/cancel`

URL のパスで指定した実行中の集計をキャンセルします。

要求本文:

- `reason`（任意、最大 256 文字。UTF-16 のコード単位で数える）
- 本文に `executionId` や `finalizationId` は置きません

この要求のキャンセルが保存された場合、応答 (`200`) はキャンセル後の集計リソースです。

主な固有エラー:

- `ASYNC_FINALIZATION_DISABLED` または `SESSION_NOT_FOUND` (`404`)
- `FINALIZATION_NOT_CANCELLABLE` (`409`、キャンセル済み、または別の完了・失敗が先に保存された場合)
- `GLOBAL_LIMIT_EXCEEDED` (`503`)

## 検証 API

### `GET /api/sessions/:sessionId/finalizations/:finalizationId/verification`

指定した集計の検証データを返します。

クエリー:

- `include=journal`（任意）

応答 (`200`) の `data` は `availability=available` です。

- `finalizationId`
- `proofAuthority`: 選挙の識別情報、掲示板ルート、Image ID、証明内の集計、ビットマップルート、入力コミットメントなど
- `presentation`: 表示集計、シナリオ、改ざん情報、表示可否の判定
- `verifierResult`: `status` と任意の公開 `report`
- `verification`: `checks` と `steps`
- `voterEvidence`: `availability=available` または `availability=unavailable`
- `journal`: `representation=included` の `value`、または `representation=omitted`

`available` の応答は、チェックと段階の構成、証明に結び付く値、レポートと状態、投票者の証拠、付属ジャーナル、シナリオ、表示判定の相互整合性も検査します。表示の得票数と証明の得票数の差は、失敗の証拠として保持します。その差と矛盾するチェック成功や表示判定を含むデータは拒否します。

古い集計 ID の応答には `Cache-Control: no-store` が付きます。読み取り失敗の内部理由はサーバーログに記録されます。

主な固有エラー:

- `SESSION_NOT_FINALIZED` または `USER_NOT_VOTED` (`400`)
- `VERIFICATION_NOT_FOUND` (`404`、古い集計 ID)
- `INVALID_FINALIZATION_ARTIFACT` (`500`、保存された証跡の不整合)

### `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification`

サーバー側の STARK レシート検証を開始します。現在の集計が成功済みであることが前提で、満たさない場合は `SESSION_NOT_FINALIZED`、古い集計 ID は `409 FINALIZATION_NOT_CURRENT` です。この確認は、保存済みの検証状態を読む前に行います。

保存済みの検証状態がない場合と `not_run` の場合は、検証を開始します。AWS では作業をキューに登録して `202` を返し、ローカルでは検証の完了を待って結果を `200` で返します。実行中の再送は `202` です。終了済み（`success` / `failed` / `dev_mode`）の再送は、保存済みの状態を `200` で返し、Image ID の解決と再検証を行いません。`running` の再送は、AWS でキューへの投入記録がなければ作業を再投入します。応答が示すのは検証の状態です。最終判定は、検証 GET のチェックに、ブラウザが計算した Cast の結果と、保存した投票の記録との比較の結果を合わせて決まります。

- 要求本文: 追加フィールドを許さない空オブジェクト `{}`
- 応答 (`200`) の `data`:
  - `verificationStatus`
  - `finalizationId`
  - `estimatedDurationMs`
  - `idempotent`

主な固有エラー:

- `SESSION_NOT_FINALIZED` (`400`)
- `ZKVM_RATE_LIMIT_EXCEEDED` (`429`)
- `GLOBAL_LIMIT_EXCEEDED` (`503`)

### `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification/observations`

ブラウザで確認した Cast チェックの結果を観測記録として保存します。クライアントが送るのは Cast の 4 チェックの状態だけです。サーバーは、その状態を自分のチェック結果に重ねて最終判定を導きます。

現在の集計 ID を指定し、その集計に対するサーバー検証が `success` / `failed` / `dev_mode` で終了している必要があります。

要求本文の `castChecks` は次の 4 キーをすべて含み、他のキーを許しません。各値は
`success` / `failed` / `not_run` のいずれかです。

- `cast_receipt_present`
- `cast_choice_range`
- `cast_random_format`
- `cast_commitment_match`

集計 ID は URL のパスで指定するため、本文には含めません。

応答 (`200`) の `data.status`:

- `recorded`: 初回記録
- `idempotent`: 同一内容の再送

主な固有エラー:

- `VERIFICATION_OBSERVATION_CONFLICT` (`409`; 集計 ID が一致しない、終了済みの検証結果がない、再送内容が異なる場合)
- `SESSION_NOT_FINALIZED` (`400`)
- `USER_NOT_VOTED` (`400`)

## Artifact 取得 API

二つの API とも `X-Session-Capability` を要求し、セッションと集計 ID を確認してから、ファイルの本文を直接返します。

### `GET /api/sessions/:sessionId/finalizations/:finalizationId/artifacts/bundle`

秘密データを含まない配布対象 `bundle.zip` を返します。

- `200`: ZIP のバイト列
- `206`: `Range` で要求した部分のバイト列。1 回の応答は 4 MiB までで、返した範囲は `Content-Range` で示す
- 4 MiB を超える ZIP は、範囲を指定した取得が必須

主な固有エラー:

- `INVALID_BUNDLE_REFERENCE` (`400`)
- `BUNDLE_NOT_FOUND` (`404`)
- `BUNDLE_DOWNLOAD_FAILED` (`500`)
- `BUNDLE_REQUIRES_RANGE_DOWNLOAD` (`413`)
- `INVALID_RANGE` (`416`)

### `GET /api/sessions/:sessionId/finalizations/:finalizationId/artifacts/report`

認証付きで取得するレポート `verification.json` を JSON 本文として返します。`bundle.zip` とは別のファイルで、上限は 4 MiB です。

主な固有エラー:

- `INVALID_BUNDLE_REFERENCE` (`400`)
- `REPORT_NOT_FOUND` (`404`)
- `REPORT_DOWNLOAD_FAILED` (`500`)
- `REPORT_DOWNLOAD_TOO_LARGE` (`413`)

## 掲示板と証明 API

### `GET /api/sessions/:sessionId/bulletin`

セッション所有者に、その掲示板の内容を返します。

クエリー:

- `offset`（任意、[数値のクエリー・パスパラメーター](#数値のクエリーパスパラメーター) の非負整数）
- `limit`（任意、1-1000）

応答 (`200`):

- `data.commitments`
- `data.bulletinRoot`
- `data.treeSize`
- `data.generatedAtMs`
- `data.rootHistory`（任意）
- `meta.page.nextOffset`, `meta.page.hasMore`（ページを指定した要求時）

不正な `offset` と `limit` は `INVALID_REQUEST` (`400`) です。末尾を超える `offset` には、空のページを返します。

### `GET /api/sessions/:sessionId/bulletin/consistency-proof`

掲示板の[整合性証明](../protocol/ct-merkle.md#整合性証明consistency-proof)を返します。証明は RFC 6962 の方式に基づき、古いサイズが 1 の場合に固有の表現を使います。

クエリー:

- `fromTreeSize`（必須、[数値のクエリー・パスパラメーター](#数値のクエリーパスパラメーター) の非負整数）
- `toTreeSize`（必須、同じ数値形式の非負整数）

応答 (`200`) の `data`:

- `fromTreeSize`
- `toTreeSize`
- `rootAtFromTreeSize`
- `rootAtToTreeSize`
- `proofNodes`
- `oldSubtreeHashes` / `appendSubtreeHashes`（任意）
- `generatedAtMs`

`fromTreeSize <= toTreeSize <= 現在のツリーサイズ` を満たさない組は `INVALID_SIZE` です。`fromTreeSize` が 0 の場合と、二つのサイズが等しい場合、`proofNodes` は空です。

主な固有エラー:

- `INVALID_SIZE` (`400`)

### `GET /api/sessions/:sessionId/votes/:voteId/inclusion-proof`

指定した投票の包含証明を返します。セッションの集計が完了している必要があります。取得できるのは、利用者自身の票と、S3・S4 で対象になったボット票です。それ以外の票 ID は `VOTE_NOT_FOUND` です。

応答 (`200`) の `data`:

- `voteId`
- `proof.leafIndex`
- `proof.treeSize`
- `proof.merklePath`
- `proof.bulletinRootAtCast`

主な固有エラー:

- `INVALID_VOTE_ID` (`400`)
- `VOTE_NOT_FOUND` (`404`)
- `VERIFICATION_FAILED` (`400`; 掲示板の証明を取得できない)
- `SESSION_NOT_FINALIZED` (`400`)

### `GET /api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex`

成功した現在の集計に結び付くビットマップから、証明を作る材料を返します。

パスパラメーター:

- `kind`: `included` / `seen`
- `voteIndex`: [数値のクエリー・パスパラメーター](#数値のクエリーパスパラメーター) の非負整数。セッションの利用者自身の投票位置に限定し、他の位置は `INVALID_BITMAP_PROOF_REQUEST` (`400`) で拒否する

応答 (`200`) の `data`:

- `leaf`: 自票の状態 `value`（真偽値）と、その葉だけの `nonce`（32 バイトの16進文字列）
- `auditPath[]`: `hash`, `position` (`left` / `right`)

各位置が独立した葉で、応答が含むのは自票の葉の値とnonce、兄弟ハッシュです。検証方法は[ビットマップ Merkle](../protocol/bitmap-merkle.md)で定義します。

`If-None-Match` を受理し、一致時は `304` を返します。

主な固有エラー:

- `INVALID_BITMAP_PROOF_REQUEST` (`400`; 自票以外の位置、または要求した種類のビットマップを利用できない場合)
- `USER_NOT_VOTED` (`400`)

### `GET /api/sessions/:sessionId/bulletin/sth`

集計済みセッションの STH を返します。

クエリー:

- `auditorId`（任意、1-64 文字の英数字、`.`、`_`、`-`）

ブラウザからの要求は同一オリジンである必要があります。CLI やサーバー間の要求でもセッション capability は必須です。

応答 (`200`) の `data.sth`:

- `sthDigest`
- `bulletinRoot`
- `treeSize`
- `timestamp`
- `logId`

主な固有エラー:

- `SESSION_NOT_FINALIZED` (`404`)
- `SAME_ORIGIN_REQUIRED` (`403`; 同一オリジン検証失敗)

### `GET /api/sessions/:sessionId/finalizations/current/input-commitment`

現在の集計の入力コミットメントだけを返します。

応答 (`200`) の `data`:

- `inputCommitment`

主な固有エラー:

- `SESSION_NOT_FINALIZED` (`400`)
- `CT_PROOF_UNAVAILABLE` (`400`)
- `INTERNAL_ERROR` (`500`; コミットメントの検査やハンドラー処理の失敗)

<!-- source: packages/api-contract/src/routes/inventory.ts, packages/api-contract/src/schemas/*, packages/api-contract/src/routes/inventory.test.ts, packages/api-contract/src/schemas/*.test.ts, apps/api/src/server/api/routes/hono.ts, apps/api/src/server/api/handlers/verificationObservation.ts, apps/web/src/api/*, infra/terraform/app/api_gateway.tf, apps/api/src/server/api/middleware/rateLimit.ts, apps/api/src/server/api/routes/verificationRoutes.ts -->
