# Studio 経由の niho-edit

Node.js 22 以上で `niho-edit --studio` を使う。origin は Studio の管理 origin を指定する。Cloudflare Access Service Auth の資格情報は `CF_ACCESS_CLIENT_ID` と `CF_ACCESS_CLIENT_SECRET` で渡す。Studio-native site を人として操作するときは、短時間の Access application token を `NIHO_EDIT_TOKEN` で渡すか、`cloudflared` のローカル認証cacheを利用できます。

## 認証

Node.js や `cloudflared` が入っていないスタッフの Mac には、両方を同梱した CLI と Codex スキルを導入できます。[スタッフ向けセットアップ](studio-codex-setup.md) を参照してください。

`--studio` で資格情報を明示しない場合、CLI は `cloudflared access token --app <origin>` で有効な保存済み token を取得します。token がない、または期限切れで、標準入力が対話端末なら `cloudflared access login <origin>` を開始し、取得後のtokenをその呼出しで使います。CLI自身はtokenをファイルや環境変数へ保存しません。`cloudflared` が必要です。非対話実行で保存済みtokenもない場合は `cloudflared_login_required` を返します。

Cloudflareがログイン時に表示する一時URLも認証情報として扱い、チャット・Issue・ログへ貼らないでください。

人の認証は Cloudflare Access の本人確認・ポリシーに従います。application tokenの有効期間はAccessの設定に従い最大1か月です。開発者の手作業を減らすため、普段は `NIHO_EDIT_TOKEN` を都度発行せず、cloudflaredのcacheを使ってください。CIや無人処理では人のcacheを使わず、個別のService Tokenと対象siteだけのD1 grantをSecret Managerから渡します。Service Tokenは既定で1年、APIでは期限なしも指定できますが、長期固定のsecretではなく期限付き発行と定期ローテーションを推奨します。

プロジェクト設定では、オーナーがプロジェクト名と Studio 上のサイト名を変更できます。`site-identity-read` は `{ projectName, siteName, version }` を返し、編集した snapshot を `site-identity-save --json` に渡します。名前の保存は版を照合します。公開ページのSEO用サイト名は別の設定で、未設定の場合はStudio上のサイト名が公開時の既定値になります。

```sh
niho-edit --studio --origin https://studio.example --site demo-site site-identity-read > identity.json
# identity.json の projectName と siteName を編集
niho-edit --studio --origin https://studio.example --site demo-site site-identity-save --json identity.json
```

## プロジェクトとメンバーの管理

プロジェクト一覧と作成は、Studio のログイン中ユーザー本人の Access token で実行します。これらのプロジェクト管理コマンドは Service Auth に対応しません。`projects` は参加中のプロジェクトとサイトを一覧し、`project-create` は GUI と同じタイトル・公開スラッグ・言語（`ja` または `en`）で新しいプロジェクトを作ります。作成には `--confirm` が必要です。

```sh
niho-edit --studio --origin https://studio.example projects
niho-edit --studio --origin https://studio.example project-create --title '新しいサイト' --slug new-site --locale ja --confirm
```

`members` は `--site` で指定した Site の Project ID を一覧 API から特定し、既存の owner-only membership API を呼びます。`list` で現在のメンバーと招待を読み、`invite`・`revoke`・`role`・`remove` で GUI と同じ招待・権限管理を行います。変更操作には `--confirm` が必要です。招待URLは bearer 情報を含むため既定で出力せず、手動共有が必要なときだけ `--show-invitation-url` を指定します。自身の降格・削除と最後の owner の降格・削除は拒否されます。

```sh
niho-edit --studio --origin https://studio.example --site demo-site members list
niho-edit --studio --origin https://studio.example --site demo-site members invite --email staff@example.test --role editor --confirm
niho-edit --studio --origin https://studio.example --site demo-site members revoke --invitation-id 123e4567-e89b-42d3-a456-426614174000 --confirm
niho-edit --studio --origin https://studio.example --site demo-site members role --subject access-subject --role owner --confirm
niho-edit --studio --origin https://studio.example --site demo-site members remove --subject access-subject --confirm
```

Studio-native site の共通SEO設定は owner 権限で読み書きできます。`site-seo-read` は `{ settings, version }` を返します。`site-seo-save` には編集したsnapshot全体を渡してください。設定は公開許可設定と同じ版を使うため、競合したら再読込して編集を確認します。SEO・公開許可・転送の保存は下書きで、公開ページには[サイトの公開](#studio-native-サイトの公開と版履歴)（`publish`）で出ます。

```sh
niho-edit --studio --origin https://studio.example --site demo-site site-seo-read > site-seo.json
# site-seo.json の settings を編集
niho-edit --studio --origin https://studio.example --site demo-site site-seo-save --json site-seo.json

niho-edit --studio --origin https://studio.example --site demo-site site-redirects-read > redirects.json
# redirects.json の redirects 配列を編集
niho-edit --studio --origin https://studio.example --site demo-site site-redirects-save --json redirects.json
```

`settings.localBusiness`（任意）は、サイトに1件の事業所です。各言語のトップに LocalBusiness（`<サイト>/#localbusiness`）の全項目を出し、構造化データに `localBusiness` を選んだページは WebPage の `about` で同じ `@id` を参照します。`place` を選んだページは EventVenue（住所・最大収容人数・`containedInPlace`）になります。llms.txt の「基本情報」にも同じ値を使います。GUI の「公開設定」→「事業所の情報」も同じ項目を保存します。項目は全部必須のキーで、無い値は `null`（`openingHours` は空の配列）です。

```json
"localBusiness": {
  "name": "架空のシェアリビング", "url": "https://example.com/", "image": null, "telephone": "03-0000-0000",
  "address": { "postalCode": "000-0000", "addressRegion": "架空県", "addressLocality": "架空市", "streetAddress": "架空町1-2-3 2F", "addressCountry": "JP" },
  "geo": { "latitude": 35.0, "longitude": 139.0 }, "hasMap": "https://maps.example/place",
  "openingHours": [{ "days": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], "opens": "07:00", "closes": "24:00" }],
  "priceRange": "¥700〜", "priceSummary": "1時間700円（1日上限3,300円）", "access": "駅から徒歩2分", "maximumAttendeeCapacity": 40
}
```

URL は https、電話は数字・空白・ハイフン（先頭の `+` 可）、曜日は `Monday`〜`Sunday`、時刻は `HH:MM`（閉店は `24:00` まで）、国は2文字のコードです。

`settings.organization` には、任意で `legalName`（正式名）・`address`（`localBusiness` と同じ形の住所）・`telephone`（同じ検査）・`email`（表示名や改行を含まないアドレス）を足せます。設定があれば Organization の構造化データに出します。事業所（`localBusiness`）が無いサイトでは、llms.txt の基本情報を組織の正式名（無ければ名前）・所在地・電話・URL から作ります。

`site-redirects-read` は `{ redirects, version }` を返します。各項目は `{ locale, fromPath, toPath }` で、パスはサイト内の相対パスです。固定ページとCMS項目のURLを登録でき、wildcardは使えません。保存は読み込んだversionとの照合を行い、重複した転送元や転送ループは拒否します。保存した一覧は下書きで、`publish` で公開されます。公開中のページのURLを変更したとき自動作成された転送も、この一覧（下書き）に入り、同じCLIとGUI一覧から確認・削除できます。CMS の公開が作る転送（項目の URL 変更・詳細テンプレート）は一覧に入らず、公開のたびに合成されます。

## Studio-native サイト共通スタイル

Studio-native site の色 token と文字スタイルは、GUI の「スタイル」パネルと同じ `site.styles.*` 操作で読み書きします。

```sh
niho-edit --studio --origin https://studio.example --site demo-site styles read > styles.json
# styles.json の draft.styles を編集し、snapshot全体を保持
niho-edit --studio --origin https://studio.example --site demo-site styles edit --json edits.json
niho-edit --studio --origin https://studio.example --site demo-site publish
```

`styles read` は `{ draft: { version, styles }, published: { version, styles } }` を返します。`styles edit` には `{ expectedVersion, edits }` を渡し、draft に保存します。編集は版照合付きです。ページが参照する共通値の rename/delete は利用箇所を返して拒否し、文字スタイル内の token 参照は rename と同時に更新します。styles の draft は `publish`（サイトの公開）でほかの変更と一緒に公開され、全ページの HTML に使われます。スタイルだけを公開する `styles publish` はありません（`styles_publish_removed`）。

管理サイトの共通部品ライブラリがある場合は、`styles read` の `draft` / `published` に `componentLibrary` が加わります。`styles edit` には既存の `expectedVersion` と `{ "type": "componentLibrary", "value": ... }` を渡し、同じサイトの [ComponentLibrary](component-contract.md#部品ライブラリ) を丸ごと下書きに保存します。ライブラリの revision と個々の部品の version はサーバーが採番します。通常のスタイル編集はライブラリを保持します。

`pull` した `site/styles.json` では任意の `componentLibrary` に同じ値が入ります。ページ文書の `instance` に部品 ID とページごとの値を指定できます。`check` はそのライブラリで参照を検証し、`push` は同時に変更したライブラリを配置先のページより先に保存します。欄を省略したファイルは既存のライブラリを保持します。新しい部品を使うページは共通変更 `site-styles` と一緒に `publish` します。履歴から戻した版も、その公開版が指すライブラリで表示されます。

## Studio内サイトの画像ライブラリ

```sh
niho-edit --studio --origin https://studio.example --site demo-site assets-upload --file ./sea.png --name sea.png
niho-edit --studio --origin https://studio.example --site demo-site assets-list [--provider studio-upload|kamakura-source] [--cursor <cursor>]
# アップロードした画像の名前と既定の代替テキストを変える（version は assets-list の値。取り込んだ画像は変えられない）
# asset-name.json: {"version":"<assets-list の version>","changes":{"name":"海の写真","alt":"鎌倉の海"}}
niho-edit --studio --origin https://studio.example --site demo-site assets-update studio-upload img_xxxxxxxxxxxxxxxxxxxxxxxx --json asset-name.json
```

`assets-upload` は JPEG・PNG・WebP・AVIF・GIF（20 MiB まで、拡張子で形式を決める）を 1 回の PUT で送り、`{ status: "uploaded", asset }` を返します。サイトごとの登録済み画像が 1 GiB を超える場合は HTTP 409、`result.status` は `rejected`、`reason` は `quota` で終了コードは 1 です。同じ画像の再送は既存の素材を返します。返った `provider` と `id` の参照を、ページの `img` の `asset` や CMS の image / gallery に入れます。`assets-list` は新しい順で、`assets-upload` は `pages.edit`、`assets-list` は `pages.read` の grant が要ります。`pull` / `push` は素材を同期しません（参照だけ）。

## Studio内サイトの公開配信設定と埋め込み

GUI 操作との対応は `niho-edit --help` の一覧を参照してください。

```sh
niho-edit --studio --origin https://studio.example --site demo-site site-public-read > public-settings.json
niho-edit --studio --origin https://studio.example --site demo-site site-public-save --json public-settings.json
niho-edit --studio --origin https://studio.example --site demo-site site-domain-status
niho-edit --studio --origin https://studio.example --site demo-site page-embed-register home --locale ja --json embed.json
```

`site-public-read` は `{ domain: { hostname, pathPrefix, noindex, version }, origins: { frameOrigins, resourceOrigins, scriptOrigins, connectOrigins, version }, forms: { notifyEmails, version }, map: { tileUrl, attribution, attributionUrl, version } }` を返します。`forms` はフォームの通知先（5件まで）で、版は `origins` と同じです。`scriptOrigins` は登録 JavaScript の追加読込元、`connectOrigins` は通信先です。新しい Studio サイトの `frameOrigins` は `['*']` で、任意の HTTPS iframe origin を許可します（HTTP とページ自身の origin は除外）。個別の HTTPS origin を並べれば許可を限定できます。`resourceOrigins`、`scriptOrigins`、`connectOrigins` は HTTPS origin のみを指定します。`site-forms-test` は保存済みの通知先へ確認のメールを送ります（GUI の「テスト送信」と同じ）。`map` は CMS の地図の画像の配信元で、版は `origins` と同じです。3つとも `null` は既定の地理院タイル（淡色地図）です。替えるときは、`{z}`・`{x}`・`{y}` を1つずつ含む HTTPS の URL（port と認証情報は不可）を `tileUrl` に、出典の表示を `attribution` に入れ、`attributionUrl` に任意で利用条件などのリンク先を入れます。配信元の料金と利用条件は、指定する人が確かめます。公開で反映し、地図のあるページの `img-src` にだけ、配信元と `data:`（地図の部品が読み込みの中止に使う画像）を足します。独自ドメインにはホスト名と任意の `pathPrefix`（例 `/guides`。root は空文字）を指定し、解除は `hostname: null` と空の `pathPrefix` を使います。`pathPrefix` を省略した入力は、ホスト名が同じなら保存済みの公開パスを維持し、ホスト名を変えた場合は root として扱います。root への変更は空文字を明示します。編集した JSON を両方の版を保って `site-public-save` へ渡します。変更する項目だけを保存する場合は、`domain`・`origins`・`forms`・`map` の一部だけを指定できます。`origins.version` は SEO 設定と共有します。

保存時に版が競合したら読み直して編集内容を確認します。両方を変更した際にドメインだけが保存されて後続の許可 origin の保存が失敗すると、CLI は失敗として終了し、`partial_save` と保存済みの項目を返します。再読込してから残りを適用してください。

`site-domain-status` は、保存済みの独自ドメインが公開配信につながっているかを `{ domain, pathPrefix, state, forms }` で返します（GUI の「独自ドメイン」に出る状態と同じ）。`state` は `none`（独自ドメインなし）・`connected`・`not_connected`・`unknown`（時間切れや相手の一時的な障害）です。`forms` はフォームの送信が公開配信まで届くかで、`ready`・`not_configured`（メールか Turnstile の secret が未設定）・`blocked`（前段のサーバーが POST を通していない）・`null`（確かめられない）です。Turnstile へのホスト名の登録は、外からは確かめられません。つなぐ作業は[独自ドメインの追加の手順](site-domain-cutover-runbook.md#新しいサイトに独自ドメインを足す)に従います。

配信設定は GUI と同じ owner 権限を使います。機械認証には `site.settings.read` / `site.settings.write` の grant が必要です。対応する HTTP 操作は GET `/api/edit/v2/sites/{siteId}/operations/site.public.read` と PUT `/api/edit/v2/sites/{siteId}/operations/site.public.save`、接続状態は GET `/api/edit/v2/sites/{siteId}/operations/site.domain.status` です。

`embed.json` に `{ "src": "NIHOで発行した埋め込みURL" }` を渡して接続します。既存フォームのボタン色を変える場合は `{ "refId": "現在の参照ID", "accent": "476C41" }` を渡します。`accent` は6桁の16進数か、NIHO 側の既定色に戻す `null` です。接続と色を同時に指定するときは `src` と `accent` を渡します。出力の `result.refId` をページの `ManagedEmbed` ブロックに設定して、`apply` または `save` で下書きに保存します。

フォーム内の見た目は、同じ接続操作に任意の `look` を渡して指定できます。項目は `bgColor`・`textColor`（`#` なしの6桁の16進数）、`fontSize`（`standard`・`large`）、`fontFamily`（`standard`・`gothic`・`mincho`）です。既存フォームの表示を拠点の設定へ戻すには、現在の `refId` と空の `look` を渡します。

背景と高さは `prop` 操作の `background`（`white` / `transparent`）と `initialHeight`（240〜4000 px）で編集します。公開ページで高さを固定する場合は、同じブロックの `autoHeight` に `false` を設定します。未設定または `true` の場合はフォーム内容に合わせて自動調整します。幅と角丸は `slotStyle` 操作で、`frame` の `width` と `borderRadius` を対象のブレークポイントに設定します。

接続先の origin はサイト設定で許可してください。HTTP 操作は POST `/api/edit/v2/sites/{siteId}/operations/pages.embed-register/{pageId}` で、入力に `locale` を付けます。GUI と同じ編集権限を使い、機械認証には `pages.edit` の grant が必要です。

## ライブプレビューの共有リンク

```sh
niho-edit --studio --origin https://studio.example --site demo-site site-live-preview-read
niho-edit --studio --origin https://studio.example --site demo-site site-live-preview-issue --expected-version 0
niho-edit --studio --origin https://studio.example --site demo-site site-live-preview-disable --expected-version 1
```

`site-live-preview-read` は設定と `version` を JSON で返します。変更時には、直前に読み取った `version` を `--expected-version` に指定します。`site-live-preview-issue` は新しいリンクを `result.url` に返し、前のリンクを無効にします。`site-live-preview-disable` は現在のリンクを無効にします。`version_conflict` が返ったら状態を読み直してください。

発行・無効化はオーナーが行えます。機械認証には読み取りで `site.settings.read`、発行・無効化で `site.settings.write` の grant が必要です。対応する HTTP 操作は [編集 API v1 の操作一覧](editing-api-contract.md) を参照してください。

## ファイル同期（pull・check・push）

Studio を正本のまま、サイトをディレクトリのファイルとして直すための3コマンドです。3つとも `--studio` が必須で、無ければ `invalid_arguments` です。`[dir]` の既定は `.` です。

```sh
niho-edit --studio --origin https://studio.example --site site-id pull ./site
niho-edit --studio --origin https://studio.example --site site-id check ./site --html ./preview
niho-edit --studio --origin https://studio.example --site site-id push ./site
niho-edit --studio --origin https://studio.example --site site-id publish-preview --selection selection.json --expected-version "$changes_version"
niho-edit --studio --origin https://studio.example --site site-id publish --selection selection.json --expected-version "$changes_version"
niho-edit --studio --origin https://studio.example --site site-id publish
```

ディレクトリの形です。JSON はキーを再帰的に辞書順に並べ、2スペース字下げ、末尾改行で書きます（配列の順は保ちます）。

| パス | 中身 |
| --- | --- |
| `pages/<locale>/<pageId>.json` | `read` の `document` そのもの |
| `cms/<collectionId>/<itemId>.json` | CMS 項目の `values`（訳は含めません） |
| `site/seo.json` | `site-seo-read` の `settings` |
| `site/redirects.json` | `site-redirects-read` の `redirects` 配列 |
| `site/public.json` | `{ domain: { hostname, pathPrefix, noindex }, origins: { frameOrigins, resourceOrigins, scriptOrigins, connectOrigins }, forms?: { notifyEmails }, map?: { tileUrl, attribution, attributionUrl } }`（`pathPrefix` の省略は同一 host の保存済みパスを維持、`forms` と `map` は対応する Studio だけが返す） |
| `site/styles.json` | `styles read` の `draft.styles`（共通の枠 `frame` と登録 JavaScript の metadata `scripts` を含む。[site-styles-contract.md](site-styles-contract.md)） |
| `site/scripts/<name>.js` | `site/styles.json` の `scripts` が参照する UTF-8 JavaScript（owner のみ。1ファイル256 KiB） |
| `.niho/state.json` | CLI だけが書く。各ファイルの種別・識別子・版・内容の hash・CMS 保存とページ作成の操作 ID |
| `.niho/context.json` | `check` が使う読取専用の文脈（ブレークポイント設定、公開パス一覧） |

ページ文書の `meta.withoutSiteFrame: true` を `pages/<locale>/<pageId>.json` に保存すると、そのページだけ公開時にサイト共通のヘッダー・フッターで包みません。`push` 後は通常のページ下書きとして公開できます。

版と操作 ID は `.niho/state.json` にだけあり、編集するファイルには含めません。ページに紐づく CMS binding（`cmsBindings`）はファイルに含めません。変更は `apply --cms-bindings` で行います。一覧の `filter` は `{ fieldId, equals }` か、参照・複数選択の select 用の `{ fieldId, includes }` です。読み手が操作する絞り込みと並べ替えは一覧の `refine`（形は [CMS v2 契約](cms-v2-contract.md) の「読み手の絞り込みと並べ替え」）で、結び付ける要素の ID は `pages.inspect` か `pull` した文書で確かめます。素材（画像）は `pull` せず、参照の ID だけを置きます。アップロードは `assets-upload` です。CMS の訳も同期ファイルには含めず、`localization-items-*` コマンドで読み書きし、公開は `cms-publish` で行います。CMS binding・画像本体・CMSの訳はファイル同期の対象外ですが、それぞれ専用CLIがあります。

機械認証の grant は、`pull` に `pages.read`・`site.settings.read`・`cms.read`、`push` に `pages.edit`・`site.settings.write`・`cms.edit` が要ります。新しいページを作る `push` には `pages.publish` も要ります。どれかが無いと `pull` は 403 で止まります。JavaScript の取得・登録も既存の owner が委任した `site.settings` grant と Site scope の内側で行い、Project の editor には403を返します。

- **pull**: dir が空、または同じ origin・site の state がある場合だけ進みます（`sync_dir_not_empty` / `sync_dir_other_site`）。ローカルが未変更ならサーバーの内容で更新し、ローカルだけが変更済みなら残します（`kept`）。両方が変わったファイルは触らず `conflicts` に報告し、終了コード 1 です。ローカルの変更を捨てるときは、そのファイルを消してから `pull` し直します。サーバーから消えた項目は、ローカルが未変更なら消し、変更済みなら報告だけです。JavaScript の本文は Site の owner だけが読めるため、読めない（403）`site/scripts/<name>.js` は取得せず `warnings`（`code: "script_forbidden"`）に出し、ほかのファイルは続けて取得します。手元にある同じ `.js` は消しません。
- **check**: サーバーに問い合わせません。既定は変わったファイル、`--all` で全ファイルです。ページの形式・識別子・lint、SEO・リダイレクト・スタイルの形式、1ページ 200KB 超の警告を出します。ページは保存と同じ `parsePageDocument` を `site/styles.json` の共通スタイルと部品ライブラリ付きで通し、落ちたら `{ code: "invalid_document", path, reason, nodeId? }` のエラーを出します。サーバー固有の業務ブロック契約は保存時に検証します。`--html <out>` は共通部品を展開した本文を `<out>/<locale>/<pageId>.html` に参考描画し、公開 HTML の SEO 検査をかけます。業務ブロックは空の枠で描き、head・CMS・埋め込みは公開時に描きます。描けないページは `html_render_unavailable` の警告です。`unused-token` などサイト全体の lint は `--all` のときだけ出ます。errors があれば終了コード 1 です。
- **push**: 変わったファイルだけを、ファイルごとに独立して版照合付きで下書きに保存します。1件が競合・失敗しても残りは続けます。ローカル検証（`check` と同じ）に失敗したファイルは送らず `invalid`（`reason: "check_failed"` と `errors`）です。保存が文書の検査で拒否したら（422 `validation_failed`）、`reason: "validation_failed"` と、`check` と同じ形の `errors`（`path`・`reason`・`nodeId`）を出します。結果は `saved`・`conflicts`・`invalid`・`skipped` で、競合か invalid があれば終了コード 1 です。公開はしません。
  - 新しい `pages/<locale>/<pageId>.json` は、catalog の版照合付き `page-change` で作成してから本文を保存します。既存の pageId・言語・公開パスには上書きしません。作成の操作 ID と計画を state に先に記録し、通信失敗後の再 `push` でも同じ操作を再開します。新しい CMS ファイルと、ローカルで消したファイルは `skipped` です。CMS 項目は `cms-create` で作ってから `pull` します。削除は GUI か `page-change` で行います。`site/scripts/<name>.js` は例外で、`site/styles.json` の `scripts` に同じ名前を登録した新規ファイルを送れます。
  - CMS の保存は操作 ID を state に残してから送り、通信失敗後の再 `push` では同じ ID を使います。
  - SEO 設定と `origins` は版を共有します。`seo` を先に保存し、返った版を `origins` に引き継いでから `public` を保存します。`public` は変えた側（`domain` / `origins` / `forms` / `map`）だけを送り、`partial_save` はそのまま報告します。
  - スタイルは、サーバーの現在の draft との差分を `styles edit` の edits にして送ります。使用中の値の削除は `referenced` として使用箇所を返します。名前の変更は推測しないので、`styles edit` の rename を使います。
  - JavaScript は JSON walker と分けて読み、path traversal・symlink・不正 UTF-8・上限超過を拒否します。変更した本文を先に不変 object として登録して返った SHA-256 と byte 数を `site/styles.json` に反映し、その後で styles の版を照合して保存します。競合時は公開も styles の切替も行いません。

登録 JavaScript は `PageDocument` に置かず、編集キャンバスでは実行しません。JavaScript が無くても内容が見えて操作できるようにし、文書を書き換えず、安定した `data-*` / `id` を使い、`prefers-reduced-motion` を尊重してください。共有 origin（`/s/{slug}/`）と2種類のプレビューの専用 origin では、JavaScript が他の Site と同じ origin で動き、storage を共有し、フォーム送信の `Origin` 照合も Site の境界になりません。これは Studio の利用者が owner だけの間に限って許容します。owner 以外が使い始める前に、JavaScript を含む Site は独自ドメインを必須にし、共有 origin での公開を止めます。JavaScript の読込先・通信先（`scriptOrigins`・`connectOrigins`）は GUI では編集できず、`site/public.json` で編集します。

## HTML 案の初回取り込み

`import-html` は HTML・CSS・JavaScript で作った案を、`pull` 済みディレクトリの新しいページへ一度だけ変換します。入力ディレクトリ直下に HTML を置き、ローカルの stylesheet・画像・script はそのディレクトリ内へ置きます。複数の HTML はファイル名順に取り込みます。既存ページは上書きしません。新規サイトの未公開で未編集の初期ホームだけは `index.html` で置き換えられます。

```sh
niho-edit --studio --origin https://studio.example --site demo-site pull ./site
niho-edit --studio --origin https://studio.example --site demo-site import-html ./html-plan --out ./site --locale ja
niho-edit --studio --origin https://studio.example --site demo-site check ./site --all --html ./preview
niho-edit --studio --origin https://studio.example --site demo-site push ./site
```

`<style>` とローカルの `<link rel="stylesheet">` を読み、カスケード・詳細度・`!important`・ショートハンドを解いて NodeStyle にします。`:root` の custom property は型を推定した token、`@keyframes` は共通 keyframes、`<script>` はページ限定の登録 JavaScript になります。ローカル画像と data URI は Studio の asset としてアップロードします。`html` / `body` の見た目は本文を包む根へ移し、元の `min-width` / `max-width` はノードの幅条件に反映します。新規サイトでは共通の表示幅段も `push` 時に版を照合して保存します。既存サイトの段は変更せず、必要なら `breakpoints-save` で調整します。

ページ全体を取り込むため、共通ヘッダー・フッターはそのページでは表示しません。登録 script は module として動くため、元の実行順と変数の範囲を確認してください。見た目の切替は script で `data-*` 属性だけを変え、条件付きスタイル（`when`）で編集します。スクロール時の `.js .reveal` は組み込みの `appear` に置き換えます。SVG の data URI を背景に使う場合は、画像へ変換して素材に登録します。

`push` はページ作成の計画 API が使える場合は計画を保存して再送します。Studio 内サイトのように計画 API が無い場合は、ページ一覧の版を照合する作成 API を使い、再実行時は一覧を確認します。

Google Maps の対応 iframe は管理対象の地図として取り込みます。ほかの iframe は通常の非対応タグとして報告し、div に読み替えます。

Google Fonts の `https://fonts.googleapis.com/css2` は、ページで使う family・weight・style の WOFF2 面を取得して `site/styles.json` に登録し、必要なら `site/public.json` の `resourceOrigins` に `https://fonts.gstatic.com` を足します。取得できない、未対応の面、512面の上限などで登録できない内容は `google_font_requires_registration` などの警告に残ります。ほかの外部 stylesheet は取り込みません。

単独の `@media print` は条件付きの見た目にし、`::selection` は文字色と背景色を同じ条件にします。幅などを組み合わせた print 条件、print 内の状態、ほかの選択範囲用 CSS は警告として残します。

`transition` は状態で変わる見た目を1つの時間指定で表せる場合に保存します。対象が合わない指定は警告して落とし、プロパティごとに異なる時間・遅延・イージングは長い値にまとめて警告します。

結果は `pages/<locale>/<pageId>.json`、`site/styles.json`、必要な `site/public.json` と `site/scripts/*.js`、`.niho/context.json`、`import-report.json` です。`import-report.json` には読み替えたタグ、捨てた selector・media・URL、疑似要素、font、favicon、class に依存する script などを隠さず記録します。HTML/CSS を読めない、ローカル参照が無い、内容モデルに変換できない、文書契約や上限に違反する場合は、同期済みファイルを書き換えずに停止します。

取り込み後は `check` と参考描画を確認し、375 / 768 / 1280px と各表示幅の境界前後、hover・checked・open・script の操作を元の案と比較します。差は `import-report.json` と照合してから `push` してください。以後は生成元の HTML ではなく Studio のページを正本として GUI と CLI で編集します。共通化する色 token・文字スタイルは既存の `normalize` で提案・適用します。

ページJSONの静的リストは、`itemList.fields[].kind` に `text` / `image` / `link` に加えて `backgroundImage` / `backgroundColor` / `color` を指定できます。style列も `binding` には共通 `li` テンプレート内の要素IDを使います。背景画像の行値は `{ "asset": { "provider": "...", "id": "..." } }`、`"none"`、または共通指定を保つ `null` です。背景色・文字色の行値は通常のstyleで許可される色文字列、`{ "token": "共通色名" }`、または `null` です。`check` と `push` は、URLや任意CSSの背景画像、無効な色、存在しない色token、色以外のtoken参照を文書検証で拒否します。GUIと `niho-edit --studio` は同じページJSONを読み書きします。

## 鎌倉のページ編集と公開

Studio Worker は Access で検証済みの service identity と、対象 Project・Site の `studio_cli_grants` を照合する。現在のオーナーが委任した有効な `pages.read`、`pages.edit`、`pages.publish` がそれぞれ読取、保存、公開に必要になる。公開は計画を作り、確認した計画と一意の operation ID を渡して適用する。共通 API は `/api/edit/v1/sites/:siteId` 配下で、利用できる操作を `discover` が返す。CMS の読み取り・編集・公開も、応答に含まれる `cms.*` 操作を対応する grant で呼び出す。

例の Studio origin は架空の値。Access 資格情報は引数やファイルに含めない。

```sh
niho-edit --studio --origin https://studio.example --site kamakura discover
niho-edit --studio --origin https://studio.example --site kamakura read home --locale ja > snapshot.json
niho-edit --studio --origin https://studio.example --site kamakura save home --locale ja --json snapshot.json > saved.json
niho-edit --studio --origin https://studio.example --site kamakura release-plan home --locale ja --action publish --json saved.json > plan.json
niho-edit --studio --origin https://studio.example --site kamakura release home --locale ja --json plan.json --operation-id "$operation_id"
```

`snapshot.json` の `document` を編集して保存する。競合したら現行版を読み直す。`operation_id` は UUID v4 を使い、結果が不明な場合は同じ plan・operation ID で再試行する。共通APIの入出力は[ページ編集 HTTP 契約](editing-api-contract.md)を参照。

Studio-native の CMS 詳細テンプレートで団体または人物の紹介を出すには、`document.meta.structuredData` に `"profileOrganization"` または `"profilePerson"` を入れて `save` します。Studio のエディターの「ページ設定」から選んだ場合も同じ配列に保存されます。両方を設定した場合は、配列で先に指定した種類を公開します。既に設定されている他の ID は必要に応じて残します。

## Studio-native サイトの公開と版履歴

Studio 内サイトの公開の入口は2つです。GUI の右上の「公開」と `publish --selection` は、ページと言語・共通変更を選んで公開します。選択を省略した `publish` は、サイトの未公開の変更（ページの本文・URL・公開範囲、共通スタイル、SEO・公開許可、転送、ドメインに合わせた HTML）をまとめて公開します。CMS の項目は `cms-publish`（GUI の CMS の画面の「公開」）で項目ごとに公開し、サイトの公開には含めません。共通変更を選ぶと公開中の他ページにも反映し、そのページ自身の下書きは選択に従って扱います。

`publish`・`cms-publish`・`rollback` の成功結果は `result.publicationTarget` に Site 名（`siteName`）と公開 URL の基点（`publicBaseUrl`）を返します。共有 host では `/s/<slug>` まで含むので、同じ名前の Site を区別できます。旧版の Worker や既存の CMS 受領記録では省略される場合があります。

```sh
niho-edit --studio --origin https://studio.example --site site-id changes
niho-edit --studio --origin https://studio.example --site site-id publish
niho-edit --studio --origin https://studio.example --site site-id publish --migration-all
niho-edit --studio --origin https://studio.example --site site-id site-history
niho-edit --studio --origin https://studio.example --site site-id rollback <release-id>
niho-edit --studio --origin https://studio.example --site site-id history home --locale ja
niho-edit --studio --origin https://studio.example --site site-id restore home 4 --locale ja --expected-version "$page_version"
niho-edit --studio --origin https://studio.example --site site-id pages-catalog
niho-edit --studio --origin https://studio.example --site site-id page-change --expected-version "$catalog_version" --json new-page.json
# 一度も公開していない非公開のページを削除する。delete.json: {"action":"delete","target":{"siteId":"site-id","pageId":"page-id","locale":"ja"}}
niho-edit --studio --origin https://studio.example --site site-id page-change --expected-version "$page_version" --json delete.json

# 一覧の名前を短くする（update の title）。検索結果の <title> はページ文書の title（apply の title 操作）で、変わらない
# short-name.json: {"action":"update","target":{"siteId":"site-id","pageId":"page-id","locale":"ja"},"title":"会社概要","path":"/about"}
niho-edit --studio --origin https://studio.example --site site-id page-change --expected-version "$page_version" --json short-name.json
```

下書きと、すぐ効く設定は次のとおりです。

| 操作 | 扱い |
| --- | --- |
| ページの本文（`save`・`apply`・`push`）、`restore` | 下書き |
| `page-change`（作成・題名・URL・公開範囲） | 下書き。公開中のページの URL を変えると、公開中の URL からの転送を転送一覧（下書き）に足す |
| `styles edit`、`site-seo-save`、`site-public-save` の許可 origin、`site-redirects-save` | 下書き |
| `site-public-save` の独自ドメイン・noindex | すぐ効く。HTML の canonical などは次の `publish` で新しいドメインになる |
| `cms-save` | CMS の下書き。`cms-publish` で項目ごとに公開する（英語の訳がそろっていれば英語も一緒に） |

`changes` は、`publish` が公開する未公開の変更の一覧と、その版を返します。ページ（`reason` は `new`・`draft`・`path`・`visibility`）と、サイト共通の変更（`public-policy`・`public-domain`・`site-styles`・`redirects`・`cms-schema`）です。CMS の項目は含みません。`cms-schema`（CMS の定義の変更）は、公開中の CMS の項目を、その公開中の値を新しい定義へ移して出し直します。移せない値があれば `publish` は 422 `validation_failed` と項目・欄の `reason` を出し、何も切り替えません。`publish` はこの一覧の版を条件に、全 URL を用意できた後に公開 manifest を1回だけ切り替えます。どれか1つでも生成できなければ、何も切り替えません。変更が無くても実行でき、全 URL を確かめます。描画が読んだ入力が前回の公開と同じ URL は描かず、前回の生成物を使います（コード変更の後は描き直します）。成功後に同じ版で再送すると `version_conflict` になります。CMS に結び付いたページは、その言語の公開中の CMS release で描きます。

`--selection <file|->` のファイルは `{ "pages": [{ "pageId": "about", "locale": "ja" }], "shared": [] }` の形です。`shared` は `changes` が返した共通変更 ID の配列です。ページと言語・共通変更を選び、選択していない変更は下書きに残します。空選択・重複・未知の対象・migration フラグとの混在は拒否します。

`publish-preview` は同じ選択で公開内容を準備し、最長24時間有効な `url` と `expiresAt`・`affectedUrls`・`warnings` を返します。`warnings` は空で、SEO の注意は `publish` の結果に出ます。選択を省略すると全変更をプレビューします。公開版と公開履歴は変更しません。ページは URL を開いたときに生成します。プレビューに含めた内容を直すか公開すると URL は使えなくなります。確認後は同じ `--selection` と `--expected-version` を `publish` に指定します。確定公開時に版が変わっていたら変更一覧を読み直し、プレビューを作り直します。

`publish --changed`・`--site`・`--all` とページ ID の指定は撤去しました。指定すると `publish_scope_removed` を返します。`publish --migration-all` は取込（#492）の専用で、移行記録と noindex 検証 host があるサイトだけで使えます。取り込み済みの公開版をページごとに反映し、最後に CMS 静的 route と redirect を追加します。反映中は検証 host に一部ページが見えるため、全件完了と noindex を確認するまで切り替えません。

`restore` は選んだ版を新しい下書きの版にするだけで、公開しません（`pages.restore`）。版は `history` の `id` または revision から選び、`read` または `save` のスナップショットを `--json` に渡すか、その `version` を `--expected-version` に指定します。今の共通スタイルや CMS の定義と合わない版は `validation_failed` で、下書きを変えません。`site-history` は公開版の日時・実行者・変更URLを返し、`rollback <release-id>` は選んだ公開版へ一度で戻します。戻した公開版と下書きの違いは `changes` に残り、次の `publish` で出ます。古い履歴では実行者や変更URLが未記録の場合があります。`page-change` で `action: "create"` を使う場合は `pages-catalog` の版を、`"update"` または `"visibility"` では対象ページを `read` した版を指定します。例の `new-page.json` は `{ "action": "create", "siteId": "site-id", "locale": "ja", "title": "About", "path": "/about" }` です。

公開結果の `elapsedMs` と GUI の表示時間は、変更一覧の取得を含む操作側の壁時計時間です。CLI の `serverElapsedMs` はサーバーが返した参考値で、Cloudflare Workers上のtimerはI/O間だけ進むためCPU処理時間を含みません。`publish --migration-all` はページごとの反映と最終化で返るサーバー時間を合算します。同コマンドの失敗時も `elapsedMs` と `completedBatches` を返し、サーバー時間が得られた場合はそこまでの合計を `serverElapsedMs` に含めます。95 URLの全量公開を15秒以内か判断するときは `elapsedMs` を使います。

版が競合すると HTTP 409 `version_conflict` で終了します。入力ファイルはそのまま使って最新状態と比較できます。機械認証は、`publish` に対象サイトに委任された `pages.publish` grant、`changes` に `pages.read`、`restore` に `pages.edit` の grant を使います。CMS の grant はサイトの公開に要りません。

## Studio-native CMS

管理側の Studio origin を指定して `niho-edit --studio` を使います。人として呼ぶ場合は短時間の Access application token を `NIHO_EDIT_TOKEN` に渡すか、上記の `cloudflared` cache を使います。サービスでは `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` と対象 site の D1 grant を使います。定義の適用は人の owner の権限です。例の origin と site は架空です。

```sh
niho-edit --studio --origin https://studio.example --site demo-site cms-schema
niho-edit --studio --origin https://studio.example --site demo-site cms-list posts
niho-edit --studio --origin https://studio.example --site demo-site \
  cms-publish posts item-123 --expected-version "$item_version" --operation-id "$operation_id"
niho-edit --studio --origin https://studio.example --site demo-site cms-status --operation-id "$operation_id"
niho-edit --studio --origin https://studio.example --site demo-site cms-discover
niho-edit --studio --origin https://studio.example --site demo-site \
  cms-v2 cms.release.current --json release-current.json
```

`cms-v2` の入力ファイルには対象の `siteId` を含めます。公開中の項目のページの URL は `cms-v2 cms.items.public-urls`（`collectionId` と `itemId`）で読めます。`cms.release.plan` は事前に `cms.release.current` から得た `routeTableRevision` を含めます。定義計画の `cms.schema.plan` には、同じ応答の locale と `routeTableRevision` を `routeTableVersions` に含めます。予約公開と英語だけの公開は無く（#528）、`cms-v2` の `cms.schedule.*`・`cms.localization.release.plan` / `.apply` は `cms_operation_removed` と理由を返します。下書き保存、削除・復元の操作IDは `--operation-id` で渡し、通信障害後は同じ入力とIDを再送します。`cms-publish` は `cms-read` または `cms-save` の項目版（日本語の下書き）を使い、1回の要求で、日本語と、英語の訳がそろっていれば英語も公開して `{ "status": "published", "operationId", "item", "locales", "warnings" }` を出します。`locales` は切り替えた言語です。英語を出さなかったときは日本語だけを公開し、`warnings` に理由（`translation-missing`・`translation-incomplete`・`translation-unavailable` と訳の無い欄の `fieldIds`）を返します。自動翻訳がつながった Studio は、英語に直すところがあれば公開の後で自動で訳して公開し、`warnings` は `translation-queued` です。`--translate false` でその項目は自動で訳さず、設定は項目に残ります（GUI の「公開」の横の「▾」と同じ）。公開できない入力は `validation_failed` と理由・URL です。`--studio` の `cms-publish-plan` と `cms-publish --json`（確認の段階）は `cms_publish_plan_removed` です。同じ operation ID の結果は `cms-status` でも確認できます。転送を作る場合は `--redirect true` も送ります。同じ入力とIDの再送が受領記録を返す CMS の操作には、汎用 Studio CLI の重複拒否規則に代わって CMS の規則が適用されます。[CMS v2 契約](cms-v2-contract.md)

コレクション・フィールドの定義変更は Studio GUI の「コレクションの設定」の「保存」と同じく、`cms-schema-save` の1回で保存します。内部では `cms.schema.plan` で全項目を新しい定義へ移せるかを確かめ、問題が無ければそのまま `cms.schema.apply` で反映します。現行定義の版と公開ルート版はコマンドが取得するため、JSONには変更後の定義と必要な変換値だけを書きます。`cms-v2 cms.schema.read` の応答 `result` を `nextSchema` として編集し、`schema-draft.json` に保存します。

```sh
niho-edit --studio --origin https://studio.example --site demo-site cms-v2 cms.schema.read --json schema-read-request.json > schema-read.json
```

`schema-read-request.json` は `{ "siteId": "demo-site" }` です。変換値が必要なら `replacements` に項目・locale・field ID単位の値を加えます。

```json
{
  "nextSchema": {
    "contractVersion": 2,
    "siteId": "demo-site",
    "schemaRevision": "current-revision",
    "collections": [{
      "id": "posts", "label": "お知らせ", "addLabel": "項目を追加", "ordering": "publishedAt", "pathPrefix": null,
      "titleField": "title", "slugField": null, "imageField": null, "subtitleField": null,
      "capabilities": { "create": true, "duplicate": false, "remove": true, "unpublish": true, "schedule": true },
      "fields": [{ "fieldId": "title", "key": "title", "label": "タイトル", "type": "text", "placement": "main" }]
    }],
    "retiredFields": []
  },
  "replacements": []
}
```

```sh
niho-edit --studio --origin https://studio.example --site demo-site cms-schema-save --json schema-draft.json
```

適用の結果が分からないとき（通信の失敗・5xx）、`cms-schema-save` は `apply_unconfirmed` と計画を出力して終了します。もう一度 `cms-schema-save` を実行せず、その出力を `cms-schema-apply --json` に渡して同じ operationId で送り直します（削除・種類の変更を含むときは `--confirm-data-loss`）。新しい計画を作ると全項目を作り直すためです。

保存前に影響だけを確かめたいときは、`cms-schema-plan` で計画を作り、その `candidate.changes` を見てから `cms-schema-apply` で適用します。フィールド削除または型・設定変更を含む計画の適用には `--confirm-data-loss` が要ります。

```sh
niho-edit --studio --origin https://studio.example --site demo-site cms-schema-plan --json schema-draft.json > schema-plan.json
niho-edit --studio --origin https://studio.example --site demo-site cms-schema-apply --json schema-plan.json --confirm-data-loss
```

数値・はい/いいえ・位置の欄は `fields` に次の形で書きます。`location` の `precision` は `exact`（正確な位置）・`approximate`（約 1km に丸める）・`hidden`（公開しない）で必須です。項目の値は `cms-v2 cms.items.save` で、数値は数（`85000`）、はい/いいえは `true` / `false`、位置は `{ "lat": 35.319, "lng": 139.546, "address": "架空市見本町" }` を渡します。[コレクション契約](collection-contract.md)

```json
[
  { "fieldId": "price", "key": "price", "label": "料金", "type": "number", "unit": "円", "decimals": 0, "min": 0, "placement": "side" },
  { "fieldId": "open", "key": "open", "label": "予約できる", "type": "boolean", "placement": "side" },
  { "fieldId": "place", "key": "place", "label": "所在地", "type": "location", "precision": "approximate", "placement": "side" }
]
```

変換できない値・壊れる参照・ルート衝突を含む計画は問題一覧を返し、適用できません。フォーム定義の編集には対応しません。

Studio-native CMS の訳は、共通の `localization-*` CLI（`localization-overview`・`localization-items-list` / `-read` / `-command`・`localization-release-read`）を `--studio` とともに使って読み書きします。公開は `cms-publish` で日本語と一緒に行います。訳を確認する工程は無く、公開する日本語の版に対して全フィールドに今の原文への訳がある項目だけ、英語を公開します（日本語への fallback は行いません）。英語だけを公開する入口は無く、`--studio` の `localization-release-prepare`・`localization-release-apply`・`localization-item-release-prepare` は `localization_release_removed` と理由を返します。`localization-items-translate <item-key> --json -`（入力は `{}`）は今すぐ自動で訳して英語の下書きに入れ（公開後の翻訳が失敗していた項目は英語も公開し直す）、`localization-jobs-read <item-key>` は予約の状態を読みます（[自動翻訳](cms-localization-contract.md#studio-native-の自動翻訳)）。

```sh
niho-edit --studio --origin https://studio.example --site demo-site localization-items-read <item-key>
niho-edit --studio --origin https://studio.example --site demo-site localization-items-command <item-key> --json command.json
niho-edit --studio --origin https://studio.example --site demo-site \
  cms-publish posts item-123 --expected-version "$item_version" --operation-id "$operation_id"
niho-edit --studio --origin https://studio.example --site demo-site localization-release-read
```

詳細は [CMS v2 契約](cms-v2-contract.md#cms-項目の翻訳と-locale-snapshot) を参照してください。
