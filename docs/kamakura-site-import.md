# 鎌倉サイトを検証用 Studio へ取り込む

## 検証先を登録する

Studio で検証用の新規 Project を作成し、移行元の原文 locale を指定する。登録時に発行された Project ID と Site ID を使う。Studio の `PUBLIC_SITES_PREVIEW_ORIGIN` に登録済みの共有検証 origin が必要。取込 API は `/s/{slug}` に対応する host 行が `enabled=1` かつ `noindex=1` で、公開済みページ・CMS release がないことを確かめる。最初の取込には初期 home 以外のページ、CMS 変更、redirect がない状態が必要。

新規 Project の作成者は owner になる。別担当者と共同作業する場合は既存のメンバー管理で招待する。取込は owner の短期 Access application token、または Access Service Auth と `site.migration-import` grant で実行できる。自動化では Service Token の有効期限を目安に同じ Project/Site へ grant を期限付きで登録し、取込終了後に grant を削除する。専用 grant はこの取込 API だけを許し、ページ編集・公開などの一般 grant を付与しない。CLI で点検する場合は必要な読取 grant を別に登録する。[Studio-native の登録手順](studio-managed-sites.md) [Studio CLI の認証と grant](studio-cli.md)

移行専用 grant は対象 Site の owner が委任します。発行時は Service Token の満了時刻以下の `expires_at` を設定し、取込後に同じ client・Project・Site・capability の行だけを削除します。

```sql
INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
VALUES ('<client-id>', '<project-id>', '<site-id>', 'site.migration-import', '<owner-access-subject>', unixepoch() + 365 * 86400);

DELETE FROM studio_cli_grants
WHERE client_id = '<client-id>' AND project_id = '<project-id>' AND site_id = '<site-id>'
  AND capability = 'site.migration-import';
```

## エクスポートと取込

同じ時点の移行元の公開版と現行下書きを、一つの JSON に書き出す。JSON は `formatVersion: 1` とし、保存した UTF-8 バイト列の SHA-256 をエクスポートの取得時に別途記録する。元素材は SHA-256 をファイル名にしたディレクトリに置く。取得元の版・変換指定・原本ファイル・checksum・出力する対応表は非公開の作業先で扱う。

| エクスポートのキー | 内容 |
| --- | --- |
| `siteId`, `origin`, `locale` | 移行元サイト ID、HTTPS origin、原文 locale |
| `pages` | `{ sourceUrl, sourcePageId, path, locale, visibility, published, draft }` の配列。`sourceUrl` は移行元 origin の絶対 URL、`path` は Studio の移行先パス。公開版がないページの `published` は `null`。任意の `title` はページ一覧名 |
| ページの `published`, `draft` | `{ document }`。共通定義を使う文書には `sourceComponents`, `sourceStyles` を同じ版で付ける。本文と共通定義を展開して対象の PageDocument へ保存し、取込後はページ単位で編集する。`document.meta.withoutSiteFrame: true` は、そのページだけサイト共通のヘッダー・フッターで包まない設定 |
| `assets` | `{ source: { provider, id }, url, width, height, altText, contentSha256, byteLength, aliases? }` の配列。`url` は現行の公開原本 URL、`aliases` は同じ ID に対する旧 URL・変換画像 URL。`width` と `height` が不明なら `null`。原本は各 32 MiB まで |
| `assetVariants` | 派生素材に別 ID がある場合の `{ source, original }` の配列。両方とも `{ provider, id }`。`original` は `assets` の元素材 ID |
| `cms` | `null` または `{ schema, items }`。schema は移行元サイトの [CMS v2 定義](cms-v2-contract.md)。項目は `{ collectionId, itemId, published, draft, translations? }`、`published` / `draft` は field ID → 値のオブジェクト。未公開なら `published: null` |
| `cms.items[].translations` | `{ targetLocale, published, draft }`。各版は `null`、または field ID → `{ value, reviewed }`。Studio の CMS 翻訳が対応するテキスト field と `richText` field を指定する。`richText` の `value` は訳した本文の HTML（100,000 文字まで）。`reviewed` は元の対応版で確認済みだった場合に限る。訳のある版で、訳す field（テキスト・URL・スラッグ・本文）に訳が無いものは、原文の値を確認済みの訳として入れる（今のサイトの英語ページと同じく原文の値を見せ、翻訳先の release から項目が外れないようにする） |
| `redirects` | Studio の `{ locale, fromPath, toPath }` の配列。次回公開に使う redirect 正本に取込む |
| `scheduled` | `{ kind: "page", sourceUrl, at }` または `{ kind: "cms", collectionId, itemId, at }` の配列。`at` は RFC 3339 の日時。元予約の情報を検証用計画へ保持し、公開予約ジョブは作成しない |
| `frame`, `draftFrame` | `frame` は公開版の共通枠、`draftFrame` は任意の現行下書き。形は `{ [locale]: { header, footer, overlays?, tokens?, textStyles?, layout? } }`。`draftFrame` 省略時は `frame` を下書きにも使い、空 object は全言語の枠を削除する明示値。`header`・`footer` と overlay の `body` は PageDocument の `body` と同じ節点配列で、共通部品を展開済みにする。overlay は `{ id, label, body, triggerIds, closeIds }`。ID はその言語の枠にある要素の `attrs.id` を参照する。素材・リンクはページと同じ対応で移行先へ直す。tokens は枠の中で自己完結にする（`layout` の背景画像に素材は使わない）。取込の確定で、公開版と下書きを別々にサイト共通スタイルへ保存する。サイト共通スタイルを編集済みなら確定は競合になる。契約は [site-styles-contract.md](site-styles-contract.md) |

地図、カレンダー、旧 iframe、カルーセル、フォーム、CMS 一覧・詳細を含む版には、必要な `sourceBlocks`, `presentation`, `replacements`, `frameOrigins` も付ける。`replacement.kind` は `frame`、`carousel`、`managed-embed`、`cms-list`、`cms-detail` が使える。CMS の recipe はエクスポート内の `cms.schema` と同じ collection・field ID を参照し、公開版と下書き版それぞれに指定する。変換不能・レシピ不足・CMS schema 不整合があれば、取り込み全体を確定せず停止する。`cms-list` の `binding.filter` は `{ fieldId, equals }` か `{ fieldId, includes }`（参照・複数選択の select が指定した ID を含む項目だけ。タグでの絞り込みなど）のどちらか一方です。参照の field の `includes` には移行元の項目 ID を書き、取り込みが CMS の参照の値と同じ対応で移行先の ID に直す（select の option id はそのまま）。`includes` には `{ current: true }` も書け、これは詳細で表示中の項目を参照している項目だけを出す（同じ文書の `cms-detail` が要り、field の参照先は詳細と同じ collection）。値が ID ではないので、移行先の ID への対応は掛けない。`cms-list` の `binding` には任意の `excludeCurrent: true`（一覧と詳細が同じ collection のとき表示中の項目を除く。関連記事）も書ける。詳細の本文の途中にある一覧（関連記事・作品）は、`cms-detail` の `body` に一覧の部品の節点（`KamakuraCmsList` など）を置き、同じ版の `cms-list` の置き換えで変換する。詳細の本文に置けるのは一覧の部品だけ。`cms-detail` の `binding` には、項目ごとの head を決める任意の `seo`（`{ title?, titleSuffix?, description?, image? }`。配列は field ID を 1〜4 件、順に見て最初の空でない値を使う。契約は [studio-managed-sites.md](studio-managed-sites.md)）と、項目 URL の親パス `basePath`（省略可、`/` と `/cms` 配下は不可）を書ける。一覧ページを元のパス（詳細の `basePath` と同じパス）に置いてよい。詳細ページ自身は公開されない内部のパスに置く。CMS bindings は対応する PageDocument 版の `managed_page_versions.bindings_json` に保存する。`richText` field は `target: "rich-text"` で結び付ける（`text` では HTML がそのまま文字で表示される）。`binding.fields` の各要素には、日時の表示形式 `format`（`{ pattern, timeZone? }`）と、値が空のとき要素または祖先を出さない `hideWhenEmpty`（`true` か節点 ID）も書ける（契約は [cms-v2-contract.md](cms-v2-contract.md)）。[鎌倉専用ブロックの移行](kamakura-block-migration.md)

`cms-list` と `cms-detail` の `binding.references` は、親 item の `reference` field にある参照先を、`{ templateNodeId, fieldId, fields }` で繰り返します。`templateNodeId` は対応するカードまたは詳細本文内の繰り返し要素、`fieldId` は親 collection の参照 field、`fields` は参照先 collection の field とページ要素の対応です。参照先の並びは CMS field の配列順を保ちます。参照フィールドの collection と参照先 field の target 型は取込時に検証します。

CMS の `richText` field は HTML の要素構造と許可されたインライン style を取り込み、段落・見出し・リスト・画像・引用などの各節点へ投影します。CSS 宣言は対応プロパティと値を個別に検証し、未対応・不正な宣言は除外します。位置指定、外部 CSS、背景画像 URL は取り込みません。公開 CMS 詳細も同じ検証済み変換を使い、生成した style 属性を表示できる CSP を付けます。

フォーム接続が必要な場合は別の作業ファイルを `--embed-connections` で渡す。内容は `{ sourceUrl, refId, src }` の配列。`refId` は本文変換で指定する接続 ID と一致させ、`src` は検証 origin と `/s/{slug}` 以下の対象ページに対して発行された接続 URL を使う。あらかじめ対象サイトの公開配信設定へ埋め込み origin を登録する。接続 URL は Studio の既存のページ接続設定に保存され、PageDocument と対応表には `src` を含めない。[ManagedEmbed の契約](managed-embed-contract.md)

取込前に、公開版と下書き版の各 PageDocument を `@niho/web/normalize` で分析し、描画同等性を確認できる lossless な文字スタイル集約と冗長な幅別指定の削除だけを適用する。入力exportは変更しない。対応表には各版の正規化前後のUTF-8 byte数と適用操作数を記録する。正規化の描画同等性を確認できない文書があれば、取込計画を停止する。文書の大きさは処理上限の 2 MiB だけを確かめ、それより小さい文書は大きさで止めない。`--apply` と `--finalize` は `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` を使い、短期 owner token を環境変数へ置かない。

```sh
npm run build
umask 077
node scripts/import-kamakura-site.mjs "$EXPORT" \
  --sha256 "$EXPORT_SHA256" --asset-dir "$ASSET_DIR" \
  --project "$PROJECT_ID" --site "$SITE_ID" --verification-origin "$VERIFICATION_ORIGIN" \
  > "$MAPPING_PREVIEW"
```

この実行はネットワークへ接続せず、元 JSON と原本ファイルを照合し、移行予定の対応表を出力する。フォーム接続がある場合は検証時と適用時に同じ `--embed-connections "$CONNECTIONS"` を追加する。取込を実行する場合は同じ指定に `--apply --origin "$STUDIO_ORIGIN"` を追加し、結果を別のファイルへ保存する。`STUDIO_ORIGIN` は管理用 Studio の HTTPS origin。

## 取込後の確認

- 同じ JSON、checksum、元素材、接続ファイル、サイト、owner を指定して再実行できる。確定した版を再作成せず、途中までの取込から続ける。異なるエクスポート、同じ path の別ページ、取込後に編集された取込対象は競合として停止する。
- 埋込先の launch token を再発行した場合は、同じ JSON、checksum、素材、サイト、owner、検証 origin を使い、新しい接続ファイルで `--apply` を再実行する。計画の再開を受け付けるのは、接続 URL の変更で digest が変わったページがまだ取り込まれておらず、その他の取込範囲が同一の場合だけ。既に取込 receipt があるページ、CMS、redirect、素材、共通枠などが変わった再計画は競合として停止する。
- 結果に元 URL → ページ ID と版、元素材 ID → 安定参照、元 CMS collection/item ID → 対象 ID と版を出す。検証予定の公開版と現行下書きのみを保持し、旧公開履歴を取り込まない。
- 下書きが公開版と同じ内容のページ（正規化した後の文書と CMS の結び付け）と CMS 項目（値と訳）は、下書きを別の版にせず公開版を下書きとして指す。判定は取込の準備で1回だけ行い、送る内容では `draft: null` になる。取込の後の「未公開の変更」には、本当に違う下書きと未公開の項目だけが残る。
- Studio のエディターで現行下書きを読み、版レコードから移行元の公開版と現行下書きを照合する。エディターと `niho-edit --studio assets-resolve` は対象サイト内の移行素材だけを解決する。公開用の素材解決は現行の公開原本 URL を使用し、原本バイトは SHA-256 ごとに非公開 R2 に保持する。
- 取込（`--apply`）は固定ページの公開ポインター、CMS release、CMS 公開予約、host と DNS を取込前の状態に保つ。公開版の確定と全体公開は次の手順で行う。公開ページとの比較、配信先の切替、非公開原本からの公開配信への切替は後続作業で行う。

## 公開版を確定する

全件を取り込んだら、同じ指定で `--apply` を `--finalize` に替えて実行します。

```sh
node scripts/import-kamakura-site.mjs "$EXPORT" \
  --sha256 "$EXPORT_SHA256" --asset-dir "$ASSET_DIR" \
  --project "$PROJECT_ID" --site "$SITE_ID" --verification-origin "$VERIFICATION_ORIGIN" \
  --finalize --origin "$STUDIO_ORIGIN" > "$FINALIZE_RESULT"
```

取り込んだ公開版の CMS release（原文と翻訳）と固定ページの公開ポインターを一度に確定します。公開は切り替えず、下書きは保ちます。確認済みでない翻訳は、通常の翻訳公開と同じく翻訳先の release から除きます。取込が途中の場合、保留ページがある場合、取込後に編集した取込対象ページがある場合は確定しません。確定した後は取込を追加できません。同じ指定で `--finalize` を再実行すると、同じ結果を返します。

## 検証 host で全量を公開する

1. 取込後、最初の公開より前に `site-seo-read` で対象サイトの SEO 設定を読みます。取得した `{ settings, version }` の `settings` を以下のとおり編集し、同じファイルを `site-seo-save` で保存します。

   - `settings.robotsPolicy` に `"noindex"` を指定します。主 host の `/s/{slug}` も含めて検証用ページに noindex を付けます。`robots.txt` はクロールを許可し、ページの noindex 指示をクローラーが読めるようにします。sitemap と llms の一覧は空になります。
   - `settings.organization` に、移行元で公開されている組織情報の `name`、`url`、`logo`、`sameAs` を指定します。URL は絶対 HTTPS URL で、`sameAs` は URL の配列です。
   - `settings.defaultOgImage` に、移行元の既定 OGP 画像の URL を指定します。同一サイト内の `/` から始まるパスか、公開許可設定の `resourceOrigins` で許可した HTTPS URL を使います。

   ```sh
   umask 077
   niho-edit --studio --origin "$STUDIO_ORIGIN" --site "$SITE_ID" site-seo-read > "$SEO_SETTINGS"
   # 手元のファイルの settings を編集する
   niho-edit --studio --origin "$STUDIO_ORIGIN" --site "$SITE_ID" site-seo-save --json "$SEO_SETTINGS"
   ```

   保存時に版が競合したら読み直します。公開済みのサイトでは `publish`（サイトの公開）で設定を反映します。
2. `niho-edit --studio ... publish --migration-all` を実行します。取り込んだ公開版を noindex 検証 host へ1ページずつ反映し、最後に CMS 静的 route を追加します。途中で停止した場合は同じコマンドを再実行できます。全件がそろうまで検証 host には一部ページのみ表示されます。
3. 主 host と検証 host の両方で、公開ページが `X-Robots-Tag: noindex, nofollow` を返すことを確かめます。

本番に切り替えるときは、本番の主 host と `robotsPolicy: "index"` を保存し、`publish`（サイトの公開）で公開します。検証用 host の応答は noindex を維持します。本番の生成物とフォーム接続の確認は [切替手順](site-domain-cutover-runbook.md)に従います。

## 変換で指定する SEO 値

- circle・company の詳細テンプレートの `document.meta.structuredData` に `profileOrganization`、creator の詳細テンプレートに `profilePerson` を指定します。項目ごとの名前・説明・画像に使う field ID は `cms-detail` の `binding.seo` で指定します。公開 URL は `basePath` と項目の slug から決まります。
- サイトの既定とは別の `og:image` を使う2件は、対応するページの `document.meta.ogImage` に指定します。値は `{ src, alt }` または `{ asset, alt }` です。CMS 詳細で画像を項目の field から出す場合は、`binding.seo.image` の値がテンプレートの `ogImage` に優先します。

## 変換で共通枠のモバイルメニューを指定する

- 移行元の `SitePresentation.overlays` を `frame.{locale}.overlays` に移します。各パネルは `{ id, label, body, triggerIds, closeIds }` とし、`body` には overlay 文書の `document.body` を渡します。
- `triggerIds` と `closeIds` は、同じ言語の `header`・`footer`・overlay 本文にあるボタンの `attrs.id` を参照させます。変換時に ID を変える場合は、パネルと両方の binding も同時に変えます。
- 取り込み側で枠の画像・リンクをページと同じ対応で移行先へ直します。上限はパネル8件、各 open/close ID は16件、label は160文字です。

## 今のサイトと比べる

全量を公開した検証 host を、今のサイトと URL ごとに比べます。比べるのは、status・リダイレクト先・canonical・hreflang・robots・title・description・og:*・JSON-LD の種類・本文の差の割合・主要な画像の数です。`--screenshots` を付けると、PC（1280px）とスマホ（390px）の幅で撮影し、画素の差の割合と LCP も出します。

```sh
umask 077
node scripts/compare-sites.mjs --baseline "$CURRENT_ORIGIN" --candidate "$VERIFICATION_ORIGIN/s/$SLUG/" \
  --mapping "$MAPPING" --sitemap --delay-ms 1500 --out "$PRIVATE_DIR/compare" [--screenshots --playwright "$PLAYWRIGHT_DIR"]
```

- 一覧は、取込の対応表（`--mapping`）と今のサイトの sitemap（`--sitemap`）から作ります。今のサイトへは 1 件ずつ、`--delay-ms` を空けて要求します。
- 結果は `report.json`・`report.md`（差の大きい順）です。撮影した画像と一緒に、非公開の作業先に書きます。repo・Issue には、パス・件数・割合だけを書きます。
- JSON-LD は移行元にあって検証先に見つからない種類を差として数えます。検証先で増えた種類は `report.json` の `jsonLdAdded` に記録します。
- #586 の受容差には、noindex ページ6件の canonical と、`BlogPosting` と `Article` の違いがあります。Studio は noindex ページの canonical を出さず、CMS の記事には `Article` を使います。
- 固定ページの `LocalBusiness`・`FAQPage`・`Place` はページの `meta.structuredData` から生成します。`FAQPage` は本文の `<details><summary>` にある質問と回答を使います。5・4・1件の不足が解消したことを次回比較で確認します（#601）。
- 検証 host の `noindex` など、わざと違うものは `--ignore robots` で要約から外せます。
- Playwright はこの repo の依存に入れていません。入っている場所を `--playwright` で渡します。

`cms-list` の `binding.more: true` は最初の `limit` 件を表示し、残りを日本語「もっとみる」または英語「See more」の開閉に入れます。1つの開閉一覧は100件までです。開閉（`details`）は `display:contents` で、残りの項目は一覧と同じ容器の配置（列・間隔）で並びます。`binding.moreButtonNodeId` にページの要素の ID を書くと、その要素の見た目（style）と文字で「もっとみる」を出し、その要素は元の位置には出しません（繰り返す要素の外にある要素だけ）。`more` を外しても指定した要素を保持し、無効な間は表示しません。

## Studio API

素材 PUT は正しい `Content-Length` を要求し、request body stream をそのまま R2 へ渡す。R2 の SHA-256 checksum 検証で原本を照合するため、Worker は大きな素材全体をバッファして再ハッシュしない。

`POST /api/edit/v2/sites/{siteId}/operations/site.migration-import` は `{ target: { projectId, siteId, verificationOrigin }, sourceDigest, action, payload }` を受け取る。`begin` は取込計画、`page` と `cms` は計画の digest と一致する各項目を受け付ける。`finalize` は空の payload を受け付け、全項目の取込を確かめて公開版を確定し、`{ status: "finalized", siteId, sourceDigest, planDigest, publishedPages }` を返す。取込が揃っていなければ 409 `migration_incomplete`。CMS ページでは `publishedCmsBindings?` と `draftCmsBindings?` を各文書版に対応させ、target scope と取り込み済み schema でサーバー側検証する。`PUT /api/edit/v2/sites/{siteId}/operations/site.migration-import/{assetSha256}` は同じ owner に委任された認証と `X-Import-Project`, `X-Import-Verification-Origin`, `X-Import-Source-Digest` の各ヘッダーを照合し、`application/octet-stream` の原本バイトを受け付ける。Service Token の場合は `site.migration-import` grant、Access identity、委任 owner が全リクエストで一致する必要がある。検証先の照合に失敗した場合は403、取込計画・対象版・既存の経路が衝突した場合は409、入力形式・checksum・サイズが要件を満たさない場合は400を返す。ページ本文は既存の版付き R2、CMS bindings は対応版の D1 sidecar、CMS 項目・翻訳は既存の R2 に保存し、現在の版と取込受領記録を D1 のトランザクションで確定する。
