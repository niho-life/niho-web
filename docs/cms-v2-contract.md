# CMS v2 契約と core

#373。`@niho/web/cms-v2` はホストから独立した型、入力検証、計画と適用の規則を提供します。実際の編集 API は、ホストが認証、Site の所属、認可、永続化、操作記録を実装した時点で利用できます。既存の外部ホストと `CollectionWorkspace` の接続には [CMS v1 の画面と adapter 契約](collection-contract.md) を使います。

## 契約の版と権限

ホストは認証後に Site の CMS を解決し、discover で `siteId`、`contractVersion`、`schemaRevision`、v2 では現在の権限で利用できる `operations` を返します。`discoverCmsContract` に渡す権限は、現在の membership と CLI grant の積集合です。クライアントは `parseCmsDiscovery` で対象 Site と版を照合します。識別子を受け取る各 API でも同じ Site の権限を確認します。

| 操作 | 権限 |
| --- | --- |
| `cms.schema.read` / `cms.schema.plan` / `cms.release.status` | `cms.read` |
| `cms.items.save` / `cms.items.remove` / `cms.items.restore` | `cms.edit` |
| `cms.release.plan` / `cms.release.apply` | `cms.publish` |
| `cms.localization.overview` / `cms.localization.items.list` / `cms.localization.items.read` / `cms.localization.release.current` | `cms.read` |
| `cms.localization.items.command` | `cms.edit` |
| `cms.schema.apply` | `cms.schema.apply`（owner のみ） |

予約公開（`cms.schedule.*`）と、英語だけの公開（`cms.localization.release.plan` / `.apply`）は契約から外しました（#528）。Studio-native はこれらの要求に 410 `operation_removed` と理由を返します。英語は項目の公開（`cms.publish-now`）で日本語と一緒に出します。

v1 の意味は既存の通りです。v2 を使う Site の v1 の書込み入口は、`checkCmsWriteVersion` により本文を処理する前に閉じます。旧クライアントから版番号が届かない場合は v1 と判断します。v2 の項目変更は、読取り時の `expectedSchemaRevision` と `expectedRevision` の両方が必要です。確認付きの適用要求にも `siteId` を含め、scope と照合します。定義・release 操作は v2 の経路だけに公開します。未対応版と競合は区別し、v2 の変更要求を v1 へフォールバックしません。

## 定義と項目

`CmsSchema` は Site、`contractVersion: 2`、`schemaRevision`、コレクション定義、引退済み `fieldId` を持ちます。field は同じコレクション内で不変の `fieldId`、既存画面との接続や人が読む名前に使う `key`、表示する `label` をそれぞれ持ちます。項目の正本の値、定義の `titleField` 等の役割、外部の結び付けには `fieldId` を使います。画面の既存 adapter に値を渡すときだけ現在の `key` に変換します。削除済みの `fieldId` は再利用せず、同じ field を名前変更するときは `fieldId` を引き継ぎます。

詳細 URL は既定で `pathPrefix` と `slugField` から作ります。必要なコレクションだけ `pathField` に `text` field を指定すると、その値を項目ごとの正規化済み URL path として使い、一覧 URL は従来の `pathPrefix` に残します。`pathField` はロケール間で翻訳せず、英語の公開 URL を解決するときだけ `/en` を前置します。固定ページ・テンプレート・別項目・転送との衝突は公開計画で拒否し、URL を変更した項目には旧 path からの転送を作ります。

値の形は既存の型と共通です（`number`・`boolean`・`location` を含む。[コレクション契約](collection-contract.md)）。v2 は知らない `fieldId` を拒否します。`CmsItemRevision` は `siteId`、`locale`、`collectionId`、`itemId`、`schemaRevision`、`revision`、`values` を持ちます。保存するたびにホストが不変の `revision` を発行します。`parseCmsDraftWrite` の `save` は当該定義にそろえた全 field の値を扱います。

`location` の公開する位置の細かさ（`precision`）は、公開物を作るサーバー側で適用します。下書きと項目の版は正確な値を持ち、`planCmsRelease` が release に入れる値を丸める（`approximate`）か取り除きます（`hidden`。住所を含む）。必須や範囲は元の値で確かめます。公開ページ・詳細・共有の下書き確認（live preview）は release と同じ値を使い、公開中の版と下書きの比較も同じ値で行います。定義の移行は公開中の版の元の値から作り直すので、`precision` を変えると次のサイトの公開で公開値も作り直されます。`number`・`boolean`・`location` は翻訳せず、訳の版は元の言語の値をそのまま持ちます。

項目状態は `draftRevision`、`publishedRevision`、`deliveryState`、`schedule`、`tombstone` を分けます。`cmsWorkspaceItem` はこの状態から既存の `status`、`scheduledAt`、`publishFailed` と値を組み立てます。公開中の版と下書きが違えば「変更あり」です。配信中は「反映中」を優先し、予約時刻と失敗は別に表示します。tombstone のある項目は一覧と読取りから外します。削除の前に公開から外し、配信待ちが終わるまで待ち、予約を取り消します。復元で戻るのは以前の下書きです。再公開には新しい release が必要です。

## 版付きルート表

ホストは Site と locale ごとに `CmsRouteTable` を発行し、`revision` を更新します。予約には公開 CMS 項目、CMS またはホスト所有の転送、固定ページ、動的テンプレート、その他の予約 path を含めます。path は query・fragment・末尾 slash のない正規化済み URL path です。CMS はホストの予約を編集しません。

`cms.release.plan` の `routeTableRevision` は必須です。計画時に現在版と違えば conflict を返します。`planCmsRouteTable` は locale の CMS 項目と CMS 所有転送を新しい snapshot に置き換え、固定ページ・テンプレート・予約 path・ホスト所有転送を保持します。固定 path、テンプレートに一致する path、別の CMS 項目、転送元との衝突を見つけた場合は計画を invalid にします。項目の公開 path が前の release から変わった場合は、旧 path から新 path への一段の転送を自動生成します。更新後の予約表はホスト所有の保持分を含め100,000件以下とし、超える計画は `invalid` を返します。snapshot には更新後の完全な route table と転送が入り、release の適用では公開 pointer と route table を同じ CAS で切り替えます。予約実行時にも現在の route table で release 全体を再検証します。

定義移行の入力 `routeTableVersions` は Site の全 locale の現在版を含みます。`planCmsMigrationWithRouteTables` は locale ごとの全 migration item の新 path を予約表と照合し、固定 path、template、予約 path、他の公開 CMS 項目との衝突を計画へ追加します。確認 token は route table の全 locale 版に結び付けられ、適用直前に一致しなければ conflict です。Studio-native は不変 route table を非公開 R2 に保存し、最後に公開した snapshot の revision を D1 の CMS state に保持します。計画時にはStudioで管理する固定・予約 pathを照合し、snapshot に更新後の完全な route table を含めます。

## 定義の移行

1. `cms.schema.plan` に期待する定義の版、全 locale の `routeTableVersions`、完全な次の定義、必要なら項目ごとの変換値を渡します。ホストは Site の全 locale の編集可能な下書きと、ごみ箱から復元できる下書きを読みます。
2. `planCmsMigration` は `fieldId` で対応づけ、追加・名前変更・変換・削除を示します。互換のある型の値は引き継ぎます。変換できない値と、この変更で新たに通らなくなる値（必須にした欄が空など）は対象項目と field を返し、明示的な置換値と再計画が必要です。下書きは必須の欄が空でも保存できるため、前の定義でも通らなかった欄は問題にしません（公開のときに確かめます）。削除した field の過去値は不変の旧版に残します。削除するコレクションの項目は `removedItems` に元 revision を含め、適用時の再確認まで追跡します。ごみ箱の下書きも新しい定義へ移せますが、生きている項目の参照先にはできません。
3. ホストは `CmsMigrationImpact` で CMS リスト、テンプレート等への結び付けの影響と、公開予定パスの衝突を追加します。確認できる計画だけに期限付きの確認 token を発行します。計画を要求した人が owner に変わっても、別 actor はその token を使えません。owner 本人が plan と apply を行います。
4. `cms.schema.apply` は `checkCmsSchemaApply` で token、Site、actor、期限、現在の定義と下書き、影響の変化を再確認します。ホストは同じ CAS 内で新しい定義の版と移行した下書き、操作受領記録を確定します。まだ書き込まれていない版と保存済み履歴が重複しないよう、版の採番もホストが管理します。

既存の不変 release は移行で書き換えません。Studio-native はサイトの公開で、公開中の release の項目の公開中の値を新しい定義へ移した新しい版（日英）で release を作り直します（項目の下書きは移行で別に移す）。新しい定義で release を作る際は、その定義で検証された項目版を明示的に選びます。ホストは `CmsMigrationImpact` の結果を利用して、公開中または予約された項目への影響も計画に出せます。

## Release

`cms.release.plan` は1つの Site と locale の現在の release ID、定義の版、ルート表の版、公開後に含めたい全項目の `collectionId` / `itemId` / `revision`、明示する転送表を固定します。日時 `at`（予約）は受け付けません。対象に残す既存項目の版も選択に含めます。snapshot の順序は項目選択の順序で、ホストは適用時も同じ順序を使います。

`planCmsRelease` は同じ Site、locale、版の項目を読んで公開用に変換します（位置は `precision` に従って丸めるか取り除きます）。必須値、同じ snapshot 内の参照先、削除済みの項目、スラッグ、重複 path、版付き route table の衝突を検証します。CMS route は route table の case-sensitive な path と CMS slug の大文字・小文字をそのまま保ちます。転送先は公開項目または固定 route です。転送は1回で解決し、転送元は現在の route を占有できません。固定ページ、テンプレート、予約 path、ホスト所有転送との照合は route table を通して行います。slug 変更で自動生成する転送と明示転送の合計は25,000件以下です。上限を超える計画は `invalid` を返します。公開される本文にはホストの無害化と公開素材の検査が必要です。

元の言語の release から外した項目は、訳の公開中の release からも同じ確定で外します（応答の `result.locales` に切り替えた言語）。`cms.release.apply` はサーバーで保持した確認内容を `checkCmsReleaseApply` で再構成し、元の計画と一致する場合に、その要求の中で公開まで終えます。snapshot の保存後、ページの公開と同じ準備で公開物を作り、公開版の切替・CMS の state・release 履歴・項目の公開記録・受領記録・監査を1つの D1 transaction で確定します。応答は `{ status: "published", operationId, result: { releaseId, locale, publishedAt } }` です。公開できない入力（結び付けの値・URL の衝突・公開設定）は 422 `validation_failed` と `reason`・`failedUrl`・`problems`、版の競合は 409、保存先の障害は 503 `host_failure` で、いずれも何も変えません。`cms.release.status` は互換のため残し、現在の権限を再確認して、同じ Site、actor、操作の受領記録の結果を返します（公開済みは `delivery.state: "delivered"`）。完全に同じ request の再送だけ既存結果を返します。同じ ID で異なる操作や入力を送ると conflict です。成功済みの再送は確認期限の判定より先に受領記録を確認します。

`planCmsSchedule`・`dueCmsSchedule`・`cancelCmsSchedule` は、予約を持つホストが項目の状態（`schedule`）を作るための型として残します。Studio-native は予約を持ちません。

Studio-native の CMS 項目の公開（GUI の「公開する」と CLI の `cms-publish`）は `cms.publish-now` に `expectedVersion`（日本語の下書きの版）と `operationId` を渡し、`cms.release.apply` と同じ1つの batch で公開まで終えます。英語の訳がそろっていれば、英語の release も同じ batch で切り替えます（言語ごとの release を1つの確定で切り替える）。英語が無い・そろっていない・公開できないときは日本語だけを公開し、理由を返します。日本語が公開中の版と同じなら、英語だけを切り替えます。応答は `{ status: "published", operationId, item, locales, warnings }` で、`item` は公開後の項目、`locales` はこの公開で切り替えた言語、`warnings` は `{ code, message, fieldIds? }`（`translation-missing` / `translation-incomplete` / `translation-unavailable` / `translation-queued`）です。自動翻訳のある Studio では、任意の入力 `translate`（項目の「英語も自動で訳して公開する」、既定はオン）を受け、項目は `autoTranslate` を持ちます。英語に直すところがあって予約したときの警告は `translation-queued` です（[Studio-native の自動翻訳](cms-localization-contract.md#studio-native-の自動翻訳)）。同じ actor・操作 ID・入力の再送は受領記録から同じ結果を返します。

Studio-native site はごみ箱を含めて Site ごとに最大500 CMS item IDを保持します。公開snapshotは2 MiB、保持するCMS revisionは合計100 MiBまでです。snapshot の項目は、任意の `firstPublishedAt`（初めて公開した時刻）と `contentModifiedAt`（値が変わって公開した時刻）を持ちます。`planCmsRelease` は context の `now` と `previous`（同じ locale の前回の release）から、値で比べて決めます。前回の release にあって時刻の無い項目は、ホストの `initialTimes` で初期の時刻を決めます（`now` にはしません）。確定（`checkCmsReleaseApply`）は時刻を除いて計画と比べ、確定の時刻で付け直します。Studio-native は release を項目の内容への参照の一覧として保存し、同じ内容は1回だけ保存します。公開計画は最大500 itemと25,000転送を受け付け、別途route tableとの衝突を検査します。`cms.release.plan` は大きな転送表を受け取るためrequest bodyを4 MiBまで許容しますが、生成snapshotには2 MiB上限が適用されます。上限を超える保存・公開は現在の下書きと公開pointerを変更せず拒否します。公開適用は要求の中で反映まで終え、outbox に job を残しません。PageEditor の通常の CMS list は25件、`search`・`refine`・`map`・`more` 付き list は500件が上限で、この CMS 保存上限とは別の制約です（[件数の上限と「もっとみる」](#件数の上限ともっとみる)）。

メモリ内参照ホストと Studio-native の適合テストで認可、永続化、公開、復元を確認できます。Studio の保存順序、容量、バックアップと復元は、運用契約を参照してください。[Studio-native site 契約](studio-managed-sites.md#cms-の公開と復旧)

## CMS 項目の翻訳と locale snapshot

Studio-native CMS は同じ `CmsSchema` と項目の `fieldId` を使い、テキスト・長文・URL・slug の field ID ごとに翻訳 overlay を作ります。訳は[自動翻訳](cms-localization-contract.md#studio-native-の自動翻訳)か手入力で用意します。手編集は後の自動候補で上書きせず、原文 fingerprint が変わった訳文は再確認が必要です。Studio の rich-text field は、本文の HTML をそのまま1つの訳す項目（`format: "html"`）にします。GUI は日本語の本文と同じリッチテキストの編集欄で訳文を直し、公開の安全性は公開時の HTML の変換で確保します（#708）。

翻訳 workspace は原文 locale の公開版を原文として表示し、訳文を保存します。訳を「確認済み」にする工程はありません（#678）。訳は項目の公開（`cms.publish-now`）で、公開する原文の版に対して全フィールドに今の原文への訳（`draft` または `reviewed`）があるときだけ、新しい locale revision として固定します。訳の無いフィールド・原文更新後の訳（`review-needed`）・訳せないフィールドがある項目の訳は出さず（公開中の訳はそのまま）、原文 locale の値へフォールバックしません。原文更新後の訳は、直して保存するか `review-current`（GUI の「このままにする」）で今の原文の訳にします。参照（`reference`）は同じ locale の release の中で解決するので、その locale に無い項目への参照は locale revision から外し、必須の参照が空になる項目の訳は出しません。ほかの英語公開項目は現在の版を引き継ぎます（英語の公開中の項目は1回だけ読み、新しい訳の版だけを書く）。英語の URL 表は、同じ公開で出す原文 locale の release の公開パスを予約済みにします。公開 route は `/{locale}/cms/...` で、固定ページや別 route との衝突を検査します。

CMS 定義は Site ごとに一つです。editor は項目と訳を公開できます。定義の変更・適用は owner のみです。Studio-native の CMS の公開は、ページの公開と同じ公開版の切替で行います。外部 host も CMS 全体の locale snapshot を一単位として公開します。自サイトの認証、保存先、配信・公開 pointer は host が管理します。

### 公開素材の manifest

画像とギャラリーに保存する値は `{ provider, id }` の安定素材参照です。`collectCmsReleaseAssetReferences` は公開に選んだ項目版から素材参照を集めます。ホストの素材 adapter は対象 Site の素材が存在し、削除されておらず、公開を許可されていることを確認し、該当する素材の公開情報だけを `CmsReleaseContext.publicAssets` に渡します。照合できない素材の情報は返しません。Studio の `CmsStore` には Site と参照一覧を受け取る resolver を接続できます。resolver が未設定の Site では素材付きの公開計画はエラーになります。

公開 snapshot の `assetManifest` は、選んだ版で実際に使用する素材ごとの `reference`、`url`、`width`、`height`、`altText` を含みます。URL は閲覧者が認証なしで利用できる HTTPS URL または配信先と同じ origin のルート相対 URL です。寸法は正の整数または `null` です。素材情報の欠落、未検証の旧 URL、無効な配信情報があれば公開計画を止めます。本文に含まれない下書き素材や adapter が余分に返した素材は manifest に入りません。適用時と Studio の公開切替直前にも公開条件と元の manifest との一致を照合します。

保存済み snapshot は `parseCmsReleaseAssetManifest` で全参照と manifest の一致を確かめます。旧 snapshot に manifest が無い場合、素材参照が無いものは空配列として読めます。Studio の CMS 詳細は manifest の URL、寸法、代替テキストで画像を描画します。下書きプレビューは、認証した actor・Site・項目版に固定された短命の別操作で提供し、素材参照と配信用 URL を含みません。

## Studio-native の HTTP 接続

管理画面は `/api/projects/{projectId}/sites/{siteId}/cms/v2/discover`（GET）と、その `/cms/v2/{operation}`（POST）を使います。機械クライアントには同じ操作を `/api/edit/v2/sites/{siteId}/capabilities`（GET）と `/api/edit/v2/sites/{siteId}/operations/{operation}`（POST）に公開します。POST 本文に `siteId` を含めます。R2 を有効にした Studio-native site のみが対象です。

JSON リクエスト本文は `cms.items.save` が128 KiB、`cms.release.plan` が4 MiB、その他の操作が64 KiBまでです。本文全体を UTF-8 のバイト数で数え、上限超過は `400 invalid_request` を返します。

Studio-native の1サイトに保存できる CMS 項目は、全コレクションの復元可能な削除済み項目を含めて500件です。上限を超える作成は `409 quota_exceeded` を返します。公開計画には最大500項目と25,000件の明示転送を指定できます。[Studio-native site の容量制限](studio-managed-sites.md#cms-の公開と復旧)

旧CMSの公開画像URLを移行する場合、ホストは `kamakura-source` provider の安定参照へ変換し、サイト専用の非公開 `CMS_OBJECTS` manifest に URL と公開metadataを保存できます。公開計画は同じサイトのmanifestにあり、許可された安定参照だけを公開snapshotのasset manifestへ含めます。manifestが無い、別サイトのもの、またはURLが契約外の場合は公開を止めます。

| Studio の追加操作 | 入力と結果 |
| --- | --- |
| `cms.items.create` | `collectionId`、`contractVersion: 2`、`expectedSchemaRevision`。空の下書き（slug の欄があれば 8 文字の英小文字と数字のアドレスだけ入れる）と不透明な項目ID・revisionを発行 |
| `cms.items.list` | `collectionId`、`deleted`、任意の `cursor`。項目概要と次の cursor を返す。cursor は site・actor・コレクション・ごみ箱の選択・現在世代に固定 |
| `cms.items.read` | `collectionId`、`itemId`。現行の下書き版と項目概要 |
| `cms.items.public-urls` | `collectionId`、`itemId`。公開中のページの URL を `source`（元の言語）と `target`（訳）で返す。公開していない言語は `null`。下書きのアドレスではなく公開中の版の経路から決めるので、公開前のアドレスの変更は含まない |
| `cms.release.current` / `cms.release.snapshot` | 現在の公開 snapshot、または `releaseId` で公開済みの snapshot を取得。`cms.release.current` は、元の言語の公開ページにある詳細テンプレートの基準パス（項目のページは `基準パス/slug`）を collection ごとに `templatePaths` で添える |
| `cms.localization.overview` / `cms.localization.items.list` / `cms.localization.items.read` | 翻訳対象、項目の安定 unit ID、原文版に対する訳文状態を取得 |
| `cms.localization.items.command` | `set-value` / `review-current` で訳文を保存・確認。項目 overlay 版と原文 revision の両方を CAS で照合 |
| `cms.localization.items.translate` / `cms.localization.jobs.read` | `itemKey` と `operationId` で、その項目を今すぐ訳す（`cms.edit`）。自動翻訳の予約の状態を `jobId`（item key）で読む（`cms.read`） |
| `cms.localization.release.current` | 現在の locale snapshot を読む |
| `cms.preview.prepare` / `cms.preview.read` | `collectionId`、`itemId`、現行の `revision` から5分間に1度だけ使える `previewId` を発行し、POST の `previewId` でプレビューを読む。認証中の actor、site、版、定義を照合 |

翻訳原文は最後に公開した原文 locale のリリース snapshot から読みます。公開前の CMS 下書きは `sourceDraftPending` で知らせますが、その下書きだけでは英訳を古い状態にしません。原文 locale を公開すると snapshot の版が切り替わり、その版を元にしていない英訳が `source-changed` になります。

作成・保存・削除・復元は `X-Studio-Operation-Key` に不透明な操作IDを指定します。定義と公開計画の適用は plan に含まれる `operationId` を本文に入れます。D1 が確定済みの同じ actor、site、操作ID、操作、入力には保存済みの同じ受領記録を返します。公開受領は `cms.release.status`、現在反映された版は `cms.release.current` で確認します。現在の公開版、schema、固定ルートなどの前提が変わった場合、別の確認計画が必要です。

GUI、Access 人トークン、Access サービスの現在の権限を操作ごとに照合します。定義の適用は人の owner のみです。プレビューの参照IDはURLに載せず、ログ・履歴・公開 snapshot にも含めません。読み込み応答は no-store / no-referrer / noindex。使い切った参照ID、期限切れ、対象の下書きが更新された参照IDは404になります。

英語の公開中の snapshot は `niho-edit --studio localization-release-read` で読めます。英語の公開は `niho-edit --studio cms-publish <collectionId> <itemId>` で日本語と一緒に行います。`--studio` の `localization-release-prepare`・`localization-release-apply`・`localization-item-release-prepare` は理由付きの誤りです。

既存の共通 `cms.schema` / `cms.list` / `cms.read` には従来の DTO を返します。同じ `/api/edit/v1` の形式で書き込む Studio クライアントは、`X-Studio-CMS-Version: 2` を送ります。このヘッダーによって版を宣言した要求は内部の v2 revision と release で処理します。宣言のない書込みは `409 unsupported_version` です。公開 apply の応答は再送時も保持されます。v2 の `cms.release.status` と legacy の `cms.operation-status` は、互換のため受領記録の結果だけを返します。

## 外部ホストへの配信

公開 CMS は immutable な release と Site の公開目録を使い、後の schema / 下書き変更を公開済みページへ反映しません。

## PageDocument と CMS の結び付け

`lists[]` は任意の `search: { inputNodeId, statusNodeId, emptyNodeId, fieldIds }` を持てます。`inputNodeId` は繰り返しの外にある、アクセシブルな名前付きの `input[type=search]`、`statusNodeId` は件数、`emptyNodeId` は0件の説明を出す単純なテキスト要素です。検索要素の重複、繰り返しや別 binding の要素の共用は拒否します。`fieldIds` は同じ collection の text・longText・richText・select・tags・slug を1〜20件指定できます。追加パネルの「一覧の絞り込み」の部品「キーワード検索」で、この検索欄を足せます。検索時は `limit` による打ち切りを行わず、公開項目すべて（[500件まで](#件数の上限ともっとみる)）を出力します。500件を超える公開は止めて項目を絞り込むよう案内し、0件でも runtime は件数と0件説明を初期化します。select は表示名だけを検索し、内部の選択肢 ID は検索語に含めません。

公開 HTML にはその不変 release の項目ごとの検索文字列だけを属性として escape して埋め、ドラフト・参照先・別 Site のデータを検索のために読み足しません。select は option の label、richText は host が許可したテキスト投影を使います。SSR は全件を残し、JavaScript 無効時は入力を disabled、件数と0件説明を hidden のままにします。公開 runtime は200文字以下の `?q=` を初期値とし、NFKC・大小文字の吸収・空白区切りの AND で各一覧の DOM scope のみを絞り込み、`hidden`・件数の `aria-live`・0件説明を更新します。query の文字列を HTML に差し込みません。`input[type=search]` は送信しない検索用に限り form 外へ置けますが、現行のdocument検証に合わせて `aria-label` または `title` を付けます。可視ラベルを `aria-labelledby` で参照する場合もfallback名を残します。

### 件数の上限と「もっとみる」

通常の一覧の `limit` は1〜25です。`search`・`refine`・`map` 付きの一覧は、`limit` で打ち切らず公開項目をすべて出します（`limit` は1〜500）。`more: true` の一覧の `limit` は1回に出す件数（1〜25）で、残りも HTML に入ります。どれも公開項目500件まで（1サイトが持てる CMS の項目数）で、超える公開は止めます。

`more` は検索・絞り込み・並べ替え・地図と併用できます。JavaScript が無効なら、残りは開閉の「もっとみる」に入った全件の一覧です。公開 runtime は、残りの項目を一覧に戻して「もっとみる」をボタンにし、条件に当てはまる項目を `limit` 件ずつ出します。条件を変えると最初の `limit` 件に戻ります。件数の表示は当てはまる全件で、地図には「もっとみる」でまだ出していない項目の印も出ます。出した件数は URL に残しません。

検索用の文字列は、一覧の項目が100件以下なら1件16,000字まで、100件を超えると合計500,000字を件数で割った長さ（500件なら1件1,000字）で切ります。項目を展開した文書は3万要素まで（保存する文書は5,000要素まで）、公開する1ページの HTML は200万字までで、超える公開は理由を示して止めます。展開して5,000要素を超える文書は Studio の公開・プレビューの経路で描きます（`PageRenderer` は保存する文書の上限で読み直します）。

索引ファイルや検索サーバーは使わず、全件を HTML に入れます。見出し・本文の要約・選択肢を持つカードの目安は、500件で HTML 約500〜600KB（gzip 約40〜50KB）、検索・絞り込み・並べ替え・「もっとみる」の1回は Apple Silicon の Mac で10〜20ms 以内です。

### 読み手の絞り込みと並べ替え

`lists[]` は任意の `refine: { filters, sort?, clearNodeId?, statusNodeId?, emptyNodeId? }` を持てます。条件の要素は、繰り返す要素の外にあるページの要素です。選択肢の見本・チェックボックス・入力欄・ボタンを作り手がページ上で自由にデザインし、ID で結び付けます（追加パネルの「一覧の絞り込み」に部品があります）。

| 絞り込みの形 | 使える型 | 結び付ける要素 |
|---|---|---|
| `{ fieldId, templateNodeId }` | select・tags・reference | `name` の無いチェックボックスかラジオを1つと文字を持つ `label`・`div`・`li`・`span`・`p`。選択肢の数だけ複製し、チェックボックスは複数選択（OR）、ラジオは1つ選択（先頭に「すべて」を足す） |
| `{ fieldId, inputNodeId }` | boolean | `name` の無いチェックボックス。チェックすると true の項目だけ |
| `{ fieldId, minNodeId?, maxNodeId?, timeZone? }` | number・datetime | number は `input type=number`、datetime は `input type=date`。少なくとも一方。日付は `timeZone`（省略は UTC）の日で比べる |

`filters` は0〜8件で同じ field は1つまで。`sort` は `{ templateNodeId, options }` で、見本はラジオ1つと文字を持つ要素、`options` は2〜12件の `{ label, fieldId?, direction? }` です。1件目は一覧の最初の並び（`order` の指定どおり）で `label` だけを持ち、2件目以降は text・longText・slug・datetime・number の field と `asc`・`desc` を指定します。値の無い項目は、向きにかかわらず後ろに並べます。`filters` か `sort` の少なくとも一方が要ります。`clearNodeId` は `type=button` のボタンです。`input` の `type=number`・`type=date` は `<form>` の外だけに置けます（フォームの送信は受け付けません）。件数と0件の説明は、`search` があれば `search` の要素を使い、`refine` には指定しません。`search` が無ければ `statusNodeId` と `emptyNodeId` が要ります。同じ要素を2つの条件に使うことと、条件の要素が別の条件の要素を含むことは拒否します。対象は公開項目500件までです。

条件の間は AND、同じ条件の中の複数の選択肢は OR で、キーワード検索（`search`）とも AND で組み合わせます。select の選択肢は定義の順、tags と reference（参照先の項目の題名）は名前の順で、一覧の項目にある値だけを出します。公開 HTML には、一覧の項目ごとに、絞り込みと並べ替えに使う値だけ（選択肢の ID・タグ・参照先の ID、真偽、数値、日付、並べ替えの値）を属性として持たせます。位置の項目は条件に使えません。

SSR は全件を最初の並びで出し、JavaScript が無効なら入力欄は disabled のまま、件数・0件の説明・解除ボタンは出しません。公開 runtime は URL の query（`f_<fieldId>`・`min_<fieldId>`・`max_<fieldId>`・`sort`・`q`）を初期値にし、条件を変えると query を書き換えます。チェック・ラジオ・範囲・解除は履歴を足すので「戻る」で前の条件に戻り、検索語の入力だけは今の履歴を書き換えます。query に無い値は無視します。同じページの2つ以上の一覧が同じ絞り込み・並び順の名前を使うときは、一覧ごとに `<名前>.<繰り返す要素の ID>`（例 `min_fee.shop-card`）で書き分け、一覧ごとの名前が無ければ名前だけの値を使います。検索語の `q` は、全一覧で1つのままです。

### 一覧と詳細の地図

`lists[]` は任意の `map: { frameNodeId, fieldId, areaButtonNodeId? }`、`detail` は任意の `map: { frameNodeId, fieldId }` を持てます。`fieldId` は `location` 型の項目です。`frameNodeId` は、繰り返す要素の外にある子の無い `div` か `section`（追加パネルの「地図の枠」）で、幅・高さ・角丸などは作り手が決めます。高さが無ければ 360px にします。`areaButtonNodeId` は `type=button` のボタン（部品「地図の範囲で絞る」）で、`refine.clearNodeId` のある一覧だけに指定できます。対象は公開項目500件までです。

公開の版の位置（丸めた値。`hidden` は null）がある項目だけに印を付けます。正確な位置は HTML・属性・JSON のどこにも出ません。位置が1件も無い地図の枠は出さず、そのページは地図のプログラムも画像の配信元も読み込みません。位置の無い項目も一覧には並びます。

地図は公開 runtime が、枠が画面に近づいたときだけ読み込みます。印は一覧の絞り込み・検索・並べ替えと連動し、近い印は件数でまとめます（押すと拡大し、同じ位置なら項目を並べて出します）。印を押すと一覧のその項目のカードを出し、カードのリンクから詳細ページへ移れます。印とまとまりはキーボードでも押せます。指で触る画面では、1本指はページを送り、地図は2本指で動かします。「地図の範囲で絞る」ボタンは地図を読み込んでから出し、押すと地図に見えている範囲の項目だけにします。範囲は URL の `bbox=南,西,北,東`（同じ名前の一覧が複数あれば `bbox.<繰り返す要素の ID>`）に入り、共有・「戻る」で再現します。「すべて外す」で解除します。JavaScript が無効なら地図の枠は出さず、全件の一覧だけになります。公開内容のプレビューは地図のプログラムを読み込まず、地図を表示しません。

地図の画像は、サイトの公開設定の `map`（[公開設定](studio-cli.md)）の配信元から読みます。指定が無ければ地理院タイル（淡色地図）で、出典を地図に出します。公開時は、地図があるページだけに、地図のプログラム、画像の配信元、`data:` の画像（地図の部品が読み込みの中止に使う）を CSP で許します。

`CmsPageBindingsDocument` は `PageDocument` に含めず、ページごとの版付き sidecar として保存します。`schemaVersion: 1`、`siteId`、`pageId`、`locale` に加え、繰り返す list node と collection、通常は上限25件（`search`・`refine`・`map`・`more` 付きは500件）、任意の field filter / sort、node・`fieldId`・target の対応を持てます。filter は `{ fieldId, equals }` か `{ fieldId, includes }` のどちらか一方です（両方・空は拒否）。`equals` は文字の field と単数の select の値の一致です。`includes` は参照（単数・複数）と複数選択の select で、値の配列が指定した項目 ID（select は option id）を含むと一致します。select の option id は保存時に確かめますが、参照の項目 ID の存在は確かめません。`includes` には `{ current: true }` も書けます。一覧の項目のうち、参照の field が、同じ文書の `detail` で表示中の項目の ID を含むものだけを出します（サークルの詳細に、そのサークルを参照する記事を並べるなど）。この形は、`detail` の結び付けが同じ文書にあり、field が参照で、参照先が `detail.collectionId` と同じときだけ保存できます。一覧の結び付けには任意の `excludeCurrent: true` も付けられ、一覧と詳細が同じコレクションのとき、表示中の項目を一覧から外します（関連記事）。件数の上限と並び順は、外した後の項目に掛かります。詳細の項目が決まらない一覧（詳細の無い文書）には使えず、保存・取り込みで拒否します。detail は collection の slug field を使い、ページ path に slug を足した URL で公開します。field は名前が変わらない `fieldId` で参照します。 一覧の `more: true` と `moreButtonNodeId` の表示は [鎌倉サイトの取込](kamakura-site-import.md) の `cms-list` と同じです。

一覧の結び付けには任意の `noindexWhenEmpty: true` を付けられ、その一覧の項目が0件のとき、ページを noindex にします（検索に出さず、sitemap からも外れます）。host は `resolveCmsPageBindings` の source に任意の `itemDetailPath(item)`（項目のその言語の詳細ページの path）を渡せます。null の項目は、`detail-link` を持つ一覧と `references` に並べず、件数の上限・`more`・`noindexWhenEmpty` は除いた後の項目に掛かります。省略や undefined の項目は並べます。detail の `basePath` は項目の URL の親を変え（例 `/posts/category` → `/posts/category/<slug>`）、`filter`（`{ fieldId, includes }` か `{ fieldId, excludes }`）は、項目の複数選択・参照の欄が値を含む（含まない）項目だけページを出します。detail の `seo` は検索結果の題・説明・画像に使う欄（各1〜4、先頭から空でない値）を持ち、任意の `titleFormat` / `descriptionFormat`（`{value}` をちょうど1つ含む書式。題は120字、説明は300字まで）で値を差し込みます。書式は欄の指定があるときだけ保存できます。

カテゴリ別の記事一覧は、記事が参照するタグのコレクションを detail にし、記事の一覧を `includes: { current: true }` で絞って作れます。

```json
{ "schemaVersion": 1, "siteId": "demo", "pageId": "category-template", "locale": "ja",
  "lists": [{ "templateNodeId": "post-card", "collectionId": "posts", "limit": 12, "more": true, "noindexWhenEmpty": true,
    "filter": { "fieldId": "tags", "includes": { "current": true } }, "order": { "fieldId": "publishedAt", "direction": "desc" },
    "fields": [{ "nodeId": "post-title", "target": "text", "fieldId": "title" }] }],
  "detail": { "collectionId": "tags", "slugFieldId": "slug", "basePath": "/posts/category", "filter": { "fieldId": "usage", "includes": "post-category" },
    "seo": { "title": ["title"], "titleFormat": "{value}の記事｜サイト名", "description": ["title"], "descriptionFormat": "「{value}」に関する記事の一覧です。" },
    "fields": [{ "nodeId": "category-name", "target": "text", "fieldId": "title" }] } }
```

GUI の「CMS の結び付け」では、詳細ページの「ページを出す項目の絞り込み」「検索結果の題・説明に使う欄と書式」と、一覧の「0件ならページを検索に出さない」「公開一覧を検索できるようにする」「読み手の絞り込みと並べ替え」「項目を地図に並べる」、詳細の「この項目の地図を置く」で同じ項目を設定します。CLI は同じ JSON を `niho-edit apply <page> --locale <locale> --cms-bindings <file|->` で保存します。

対応する `PageEditor` は CMS 項目テンプレートの挿入、field の結び付け、下書きデータのプレビューを行います。プレビューは actor・site・page・文書版・CMS schema revision・item revision に結び付いた5分間の一回限り token を使います。`pages.read` / `pages.inspect` は対応 host だけ `cmsBindings` を返し、`pages.apply` は `pages.cms-bindings` capability を公開する host だけ sidecar の更新を受け付けます。`niho-edit apply --cms-bindings <file|->` は JSON sidecar を追加・置換し、JSON `null` で解除します。空の `operations` と sidecar だけの更新も可能です。

Studio-native は page version row に sidecar を一緒に保存します。サイトの公開は、結び付いたページをその言語の公開中の CMS release で描き、CMS `releaseId` と `schemaRevision` を page publication に固定します。要求中にページ一覧の版が変わった場合は HTTP 409 `version_conflict` になります。詳細の URL が固定ページなどと重なると、公開を切り替えずに理由と URL を返します。公開 HTML はその不変 CMS release の項目から描画し、後の CMS schema / 下書き変更を反映しません。CMS release と固定ページの公開は別々の CAS / snapshot であり、両方をまたぐ原子的な切替はありません。固定ページの公開要求では list / detail の field 型と node を検証し、detail slug の生成 URL と現在の固定・予約・CMS route を照合します。schema migration は現在のページ sidecar をすべて検査し、影響する bindings を計画へ含めます。過去の公開 page と CMS release は migration で変更しません。

本文を入れる要素は、段落・見出しなど本文の要素の種類ごとの見た目を `style.richText` に持てます（[文書の契約](document-contract.md#cms-の本文の要素stylerichtext)）。本文の中で個別に指定した見た目のほうが優先されます。

`target: "rich-text"` は `richText` field を `div`・`section`・`article` の中身にします。対象の元の中身は仮の文字だけにします。`resolveCmsPageBindings` は HTML を解析しないため、host が `richText` 変換を渡し、渡さない場合は失敗します。Studio-native は公開時と preview で本文の HTML を許可した要素と属性だけに組み直してから、ページ文書の検証と公開の制限（画像の許可 origin、安全なリンク）を通します。`script`・`style`・`iframe`・フォームは中身ごと落とし、知らない要素は外して中身を残します。表は行ごとの段落になります。見出し ID は `index_` で始まる目次の飛び先だけを残します。最初の目次の置き場（属性も中身も無い `<div></div>`、または `data-type="table_of_contents"` の `div`）には、その本文の飛び先のある `h2`・`h3` から目次（`nav` の中のリンクの一覧。`h3` は一段下げる。本文から取り出す説明文には含めない）を作ります。リンク先は http・https・サイト内パス・`#` の飛び先・安全な mailto/tel を残し、画像は https だけを残します。画像は元の指定が無ければ `max-width:100%`・`height:auto` で本文の幅に収めます。公開ページでは、詳細の本文を入れた要素の直下の段落・見出しを横幅いっぱいにし、移行元と同じ余白（段落 10px、h1 20px、ほかの見出し 10px）と、直下の箇条書きの印を既定で付けます。生成した目次の項目は、移行元と同じく行間を文字の2倍、上下の余白 5px、項目の下の間隔 16px にします。この既定は reset より強く、本文やページの要素のスタイルより弱いので、ページ側の指定で上書きできます。ページ要素を使わない CMS の標準ページも同じ変換で本文を表示します。公開 release の値はエスケープした文字列のままで、外部ホストへの配信形式は変わりません。

field の結び付け（`fields` の各要素）には、任意のキーを 2 つ付けられます。`format` は `target: "text"` を `datetime` 型の field に結び付けたときだけ使え、`{ pattern, timeZone? }` で表示を決めます。`pattern` は `YYYY/MM/DD`・`YYYY/M/D`（ゼロで埋めない）・`YYYY.MM.DD`・`YYYY-MM-DD`・`YYYY年M月D日`・`MMM D, YYYY`・`D MMM YYYY`（月は英語の略称）から選び、`timeZone` は IANA 名で省略は `UTC` です。`format` が無い日時は元の文字列のまま出します。`hideWhenEmpty` はどの target にも付けられ、`true` なら結び付けた要素を、節点 ID の文字列ならその祖先の要素（同じ一覧のひな形・同じ詳細の中で、結び付けた要素を含み、ひな形の根ではないもの）を、値が空のとき出しません。空は `null`・未設定・空白だけの文字列・空の配列です。`target: "text"` には `url` 型の field も結び付けられ、値の文字列をそのまま出します。`number`・`boolean`・`location` 型も `target: "text"` に結び付けられます。数値はページの言語の桁区切りと定義の単位を付け（`85,000円`）、はい/いいえは「はい」のとき項目名を、位置は公開する住所を出します。出すものが無いときは要素の仮の文字を残さず空にし、`hideWhenEmpty` では「いいえ」と住所の無い位置も空です。`order` には数値も指定でき、大きさで並べ、値の無い項目は向きによらず後ろになります。固定の絞り込み（`filter`）の `equals` には数値・はい/いいえ・位置を使えません。

`lists[]` と `detail` は任意で `references` を持てます。各要素 `{ templateNodeId, fieldId, fields }` は親 item の `fieldId`（`reference` 型）の参照先を、値の配列にある順で繰り返します。`templateNodeId` は一覧カード内、または詳細本文内にある `div`・`article`・`section`・`li` の繰り返し要素です。`fields` の `fieldId` は参照先 collection の field ID で、名前・画像・リンクなどを結び付けます。リンクの文字と詳細 URL は同じ `a` 要素へ `target: "text"` と `target: "detail-link"` を別々に割り当てられます。参照フィールドと参照先 field の collection・型が合わない設定、別の繰り返し範囲にある node は拒否します。公開時は同じ site・locale・schema revision の公開 release 内にある参照先だけを描画し、存在しない参照先は表示しません。

bindings の image mapping は安定 asset reference を使います。ホストがこの参照を公開描画で解決する場合は、[公開素材の manifest](#公開素材の-manifest) に固定された情報を使います。 値のある image mapping の `img` の `alt` が空なら、項目の題名（collection の `titleField`）を `alt` にします。テンプレートで書いた `alt` はそのまま、CMS に結び付けない装飾の画像は `alt=""` のままです。

## CMS 項目の翻訳

CMS v2 の翻訳 identity、下書き overlay、翻訳状態、target locale revision の生成は [CMS翻訳契約](cms-localization-contract.md) を使います。素材参照と公開時の解決は [素材契約](asset-contract.md) に従います。
