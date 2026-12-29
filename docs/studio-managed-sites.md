# Studio-native site 契約

Studio は Project、Site、メンバー、ページの版情報と公開履歴を D1 に保存し、固定ページの PageDocument 本文を非公開 R2 に保存する。固定ページの編集・管理・公開・復元は Studio GUI と共通 HTTP API で行う。未公開変更一覧と一括公開もGUI・`niho-edit --studio`で共有する。外部ホストとして登録されたサイトは、各ホストの編集 API と権限を使う。

## 作成と識別子

`PUBLIC_SITES_ORIGIN` に、Studio の管理 origin と異なる HTTPS origin を正確な origin 形式で設定し、非公開 R2 binding `CMS_OBJECTS` が利用できるときに Project 一覧の「新規プロジェクト」を有効にする。例は `https://sites.example.com`。path、query、fragment、credential を含む値は無効とする。

新規プロジェクトを作れるのは `STUDIO_PROJECT_CREATORS` に Access のメールアドレスが登録された人だけ。GUI は `GET /api/config` の `canCreateProject` が true のときだけ作成ボタンを出す。既存のプロジェクトの利用は引き続きメンバーの権限で決まる。GUI と CLI が使う `POST /api/projects` は作成権限がなければ書き込み前に 403 `project_creation_forbidden` を返す。

作成担当者がタイトル、公開スラッグ、locale を送ると、`POST /api/projects` は最初の PageDocument を R2 に保存し、次を1つの D1 batch で作る。

- Project と Site
- 作成者を owner とする membership
- `managed_sites` の一意な公開スラッグ
- 未公開の home ページと revision 1
- 作成 audit

Project と Site の ID、ページの版はサーバーが発行する。共有公開 origin は `managed_sites` の登録から Project の表示に反映する。作成後の canonical editor URL は `/projects/{projectId}/sites/{siteId}/editor`。

## メンバー招待とログアウト

運営担当者（`STUDIO_PROJECT_CREATORS`）だけを owner として招待・昇格できる。招待の承諾時にも同じ制限がある。社外の担当者には editor を使う。配備前に既存 owner と登録済みのメールアドレスを照合する。運営担当者の設定を変更しても既存のメンバーの役割は自動では変わらない。

owner はプロジェクトの「メンバー」の画面の「メンバーを招待」から、メールアドレスと role を指定してメンバーを招待する（権限の変更・参加解除も同じ画面。プロジェクト設定には置かない）。招待の有効期間は作成時から7日間に固定し、`POST /api/projects/{projectId}/sites/{siteId}/invitations` の `expiresInDays` は `7` だけを受け付ける。作成した招待は Cloudflare Email Service から指定のメールアドレスへ送信し、招待 URL の token は D1 に保存せず SHA-256 hash だけを保存する。メールのリンクを開いた人は招待先アドレス宛の Cloudflare Access One-time PIN でログインし、招待内容を確認してから明示的に承諾する。送信に失敗した場合も招待は保持し、owner に共有用の招待 URL を返す。preview と accept は token、Project/Site、期限、未使用状態、認証済みメールを検証する。token が有効でも認証メールが招待先と異なる場合は `403 invitation_email_mismatch` を返し、招待先のメールアドレスは応答に含めない。

Studio は招待 URL を読み取った後、token をアドレス欄から除く。アカウント切替では同じ招待へ戻れるよう token をタブ単位の `sessionStorage` に最大10分だけ保持し、Cloudflare Access の logout `returnTo` には含めない。Access JWT、個人情報、招待 token をアプリのログには出さない。

Studio のログアウトは Cloudflare Access のセッションを終了し、同じ Access セッションを使う他のアプリからもログアウトする。ログアウト時に削除するのは本人の端末内にある未保存作業の復旧データだけで、サーバーに保存した下書きと公開済みの内容は維持する。

### 社外の編集担当者の受け入れ

1. 配備前に、運営担当者の Access メールと既存の owner を照合する。社外の人は editor とする。Studio と公開 Worker の両方を更新し、登録 JavaScript を使うサイトの専用ドメインと共有 URL、プレビューの表示を確認する。
2. Cloudflare Access で本人のメールだけに Studio のログインを許可する。運営担当者がサイトを作成し、対象プロジェクトのメンバー画面か `niho-edit --studio members invite` で editor を招待する。招待 URL は本人だけに渡す。承諾時も招待者が owner である必要がある。
3. 一覧に参加中のサイトだけが出ること、編集と公開が可能なこと、新規作成と他サイトの操作が拒否されることを確認する。社外の担当者に運営担当者の CLI grant や共有プレビューの URL を渡す必要はない。公開する素材は公開 URL を知る人が読める。
4. 参加解除は対象プロジェクトで行い、未使用の招待を取り消す。参加解除でそのサイトの共有ライブプレビューを停止し、発行済みの選択内容プレビューの URL と cookie も失効する。必要なら新しいリンクを発行する。対象者が委任した CLI grant は失効する。ほかのプロジェクトへの参加、Access の許可、公開済みの内容は別に確認する。Studio 全体の利用も終わる場合は Access の許可とセッションを取り消す。

## ページ正本と操作

`managed_pages` は編集中の版、公開中の版、公開範囲を保持する。`managed_page_versions` は現在の下書きと公開済みの版の R2 キー、本文バイトの SHA-256、リンク索引を保持する。各版の PageDocument は `CMS_OBJECTS` の `sites/{siteId}/pages/{pageId}/{locale}/{revision}/{version}.json` に条件付き PUT で一度だけ保存する。R2 の保存後に D1 の参照を確定する。読取時はキーと文書が対象版に属すること、および本文の digest を照合する。

下書き保存リクエスト（GUI と Editing API）、`pages.apply` のリクエスト、保存する PageDocument のシリアライズ済み UTF-8 はそれぞれ 2 MiB まで。保存するたびに公開されなかった前の下書きの D1 版行を削除する。CLI の操作受領記録には確定時の R2 参照を残し、再送にはそのときの文書を返す。復元（`pages.restore`）では選んだ版の内容を新しい下書きの版として R2 に保存し、編集中の版にだけ設定する。公開はしない。保存・下書きからの公開・ページ情報の更新は `current_version` を SQL の更新条件に含める（CMS の公開や全量の公開で、公開中の版から描き直すだけのページは含めない）。ページ作成は `page_catalog_version` と一覧の版を照合する。競合時は HTTP 409 `version_conflict` を返し、ページの下書き、公開ポインター、監査履歴は保持する。

D1 に本文が残る旧版は、初回読取時に元の JSON を `legacy.json` として同じ版の R2 キーに保存する。R2 の保存が成功したあとに D1 の参照とリンク索引を確定し、`document_json` を `{}` に置き換える。移行処理が途中で失敗した場合は D1 の本文から読める。

GUI のページ操作は次のとおり。

- page catalog と PageDocument snapshot の読取
- opaque version CASによる下書き保存
- 選んだ版を下書きに戻す（`pages.restore`）。公開しない
- ページ作成、名前・URL・公開範囲の変更（`pages.change`）。下書きに保存し、公開版は切り替えない。削除も同じ操作で行う。削除できるのは、一度も公開していない非公開のページだけ（ホームは不可）。公開の記録は不変なので、一度公開したページは非公開のまま残す（一覧では「非公開のページ」に畳む）。削除は条件を満たすときだけカタログの版を進め、その版を条件にページの参照を外し、版とページを1つの batch で物理削除する（列・trigger は変えない。版の R2 オブジェクトは残す）
- 右上の「公開」で、サイトの未公開の変更をまとめて公開する（`site.publication-changes` → `site.publish`）

要素の名前（レイヤー名、PageDocument のノードの `name`）は本文と一緒に版へ保存する。公開 HTML には出さない。編集 API の discover は `pages.apply` / `pages.save` に `pages.name` を付け、GUI のレイヤーと `niho-edit --studio apply` の `name` 操作から同じ名前を付け替えられる（[編集 API 契約](editing-api-contract.md)）。

GUI の共通部品と CLI の `site/styles.json` の `componentLibrary` は、同じ共通版の下書きに保存する。各ページには配置と「ページごとの値」が残る。新しい部品を配置したページを初めて出すときは、右上の「公開」でページと「サイト共通スタイル・共通の枠・部品ライブラリ」を選ぶ。CLI では `publish --selection` のファイルで `shared` に `site-styles` を指定する。部品のデザインだけを公開すると、公開中の配置を使うページが描き直される。ライブプレビューは下書きの部品を表示する。[Studio CLI の編集手順](studio-cli.md#studio-native-サイト共通スタイル)

owner は Site の JavaScript を `POST /api/projects/{projectId}/sites/{siteId}/editor/site-scripts`（本文は JavaScript の UTF-8 bytes）で登録し、`SiteStyles.scripts` に名前・返った SHA-256・byte 数・任意の対象 page ID を保存する。本文は `sites/{siteId}/scripts/{sha256}.js` の `If-None-Match: *` を使う不変 object で、PageDocument には入れない。名前は `^[a-z][a-z0-9-]{0,40}$`、SHA-256 は小文字64桁、1ファイル256 KiB、16ファイル、合計1 MiBまで。`pages` の省略は全ページ。保存時に同じ Site のページと object の実在・size・hash を照合する。editor は GUI と CLI のどちらからも登録・変更できない。プロジェクト設定では、登録があるときだけ一覧と許可している外部 origin（`scriptOrigins`・`connectOrigins`）を読み取りで出す。外部 origin は GUI では編集せず、`niho-edit --studio` の `site/public.json`（`site-public-save`）で編集する。GUI の公開設定の保存は、保存済みの値をそのまま送り返す。スタイルを読めなくても、ほかの公開設定は読み込める。編集キャンバスの `srcdoc` ではこの JavaScript を絶対に挿入・実行しない。

登録する JavaScript は、JavaScript が無くても本文と操作が理解できる progressive enhancement にする。文書を書き換えず、対象は安定した `data-*` または `id` で選び、動きは `prefers-reduced-motion` を尊重する。登録した JavaScript は、サイトの主ドメインが専用の独自ドメインで、公開パスがルートのときだけ公開・配信する。共有 origin、パスを分けて使うドメイン、検証用 host、共有プレビューと選択内容プレビューでは実行しない。既存の公開版を復元した場合も同じ。配備前に JavaScript を使うサイトの主ドメインと、動作に必要な機能を確認する。

公開の入口は2つで、STUDIO と同じ形にする（#528）。サイトの公開（編集画面の右上の「公開」と `niho-edit --studio publish`）は、「未公開の変更」一覧から選んだページと言語・共通変更を一括して生成し、全URLを用意できた後に公開ポインターを1回だけ切り替える。生成に失敗した場合はポインターを切り替えない。変更が無くても実行でき、全 route を確かめる（入力が同じ route は描かない）。CMS の項目は CMS の画面と `cms-publish` で項目ごとに公開し、サイトの公開と一覧には含めない。CMS の定義の変更（一覧の「CMS の定義」）はサイトの公開に含め、公開中の項目の公開中の値（下書きではない）を新しい定義へ移した言語ごとの release を同じ切替で出す。移せない値は 422 で項目と欄を返し、何も切り替えない。ページと言語だけの公開や共通変更だけの公開も、同じ入口で選択する。選択を省略した CLI・API 呼出しは一覧の全件を公開する。`publish --migration-all` は取込（#492）の検証 host だけで使う。

下書きと、すぐ効く設定の区別は次のとおり。

| 変更 | 扱い |
| --- | --- |
| ページの本文、版の復元 | 下書き（`managed_pages.current_revision`）。一覧の `reason: "draft"` |
| ページの作成・URL・公開範囲 | 下書き（`managed_pages.path`・`visibility`）。公開中の版（manifest）との差が一覧の `reason: "new" / "path" / "visibility"` |
| 公開中のページの URL 変更で作る転送 | 転送一覧（下書き）に足す |
| 転送一覧 | 下書き（`managed_site_redirects`・`redirect_version`）。manifest の `redirectVersion` と違えば一覧の `redirects` |
| SEO・公開許可 | 下書き（`public_policy_json`）。一覧の `public-policy` |
| styles | draft（`managed_site_styles.draft_*`）。一覧の `site-styles` |
| 独自ドメイン・host の noindex | すぐ効く（`managed_site_hosts`）。canonical などの HTML は、ドメインの版が前回の公開から変わったときの次のサイトの公開で、今の host 設定から作り直す（一覧の `public-domain`） |
| CMS の項目 | CMS の下書き。項目ごとに公開する |

公開・復元・ページ管理は操作ごとに `expectedVersion` を持つ1要求で完結する。サイトの公開はページと言語・共通変更を選べます。選択を省略した API 呼出しは一覧の全件を対象にします。公開は一覧の版（`expectedVersion`）を条件にし、ページの版・目録・共通設定・ドメイン・転送一覧の版が読んだときのままのときだけ切り替える。CLI の discovery は呼び出し元に許可された操作を返す。D1 は Project/Site と現行の owner/editor 権限を照合し、ページ版・ポインター・監査記録を確定する。

## 共有ライブプレビュー

`LIVE_PREVIEW_ORIGIN` は Studio 管理 origin、公開 origin、共有検証 origin と別の HTTPS custom hostname に設定します。`LIVE_PREVIEW_SECRET` は環境ごとに用意する Worker secret で、リポジトリやログへ記録しません。DNS と Cloudflare custom domain を用意してから release します。専用 hostname では Studio Access を有効にしません。

サイト設定の共有プレビュー行は、閲覧メンバーに状態を見せ、owner だけにリンクの発行・作り直し・無効化を許可します。発行 token は `HMAC-SHA256(secret, siteId:version)` の先頭 128 bit で、D1 には保存しません。作り直しと無効化は version CAS で行い、前のリンクを直ちに失効させます。共有リンクを知っている人は、無効化されるまでログインせず最新の保存済み下書きを見られます。

Studio Worker は専用 origin でのみ `/live/{slug}/...` を処理します。初回 query token は HttpOnly・Secure・SameSite=Strict cookie に移し、clean URL に redirect します。Worker log の query string は redaction されます。描画対象は固定ページ・共通スタイル・CMS 原文/訳文の現行下書きです。HTML は実際のページと同じ公開 renderer を使い、フォーム送信を無効化し、外部埋め込み・GA4・計測用 script を除きます。登録した JavaScript は配信せず、CSP は `script-src 'none'` に固定します。`X-Robots-Tag: noindex, nofollow`、`Cache-Control: private, no-store`、`Referrer-Policy: no-referrer` を返し、同じ site/IP の要求を分あたり300件に制限します。

CMS 項目の「プレビュー」とデザインエディタの共有プレビュー入口は、項目または現在開いているページの path を付けます。英語項目は locale の path で開きます。リンクが無効、または path が決まっていない場合はプレビューを開けない理由を表示します。

## 選択した公開内容のプレビュー

右上の「公開」で未公開のページと言語・共通変更を選び、「選択内容をプレビュー」から確認 URL を開きます。ページは開いたときに生成します。この URL は選んだ下書きと、未選択のページ・共通設定・CMS の公開版を組み合わせます。サイト内のリンクも今回の組み合わせで確認できます。全下書きの共有リンクの発行状態に関わらず、対象 Site の公開権限で作れます。

有効期間は最長24時間です。初回の URL の token は専用 origin で cookie に移し、clean URL で閲覧します。応答は `noindex`・`private, no-store`・`no-referrer` で、フォーム送信・外部埋め込み・計測を停止します。登録した JavaScript は配信せず、CSP は `script-src 'none'` に固定します。プレビューに含めた内容を直すか公開すると、URL は使えなくなります（含めていないページの下書き保存では使えるままです）。そのときは、現在の内容でプレビューを作り直します。公開 pointer と公開履歴は、選択した変更を確定公開したときに更新します。[選択公開の規則](site-publication-contract.md#ページと言語共通変更の選択公開)

## 公開配信

独自 host/prefix の重なりは、owner と `public_domain_version` の CAS と同じ D1 batch の最初の guarded write で再確認する。競合時は host 行も version も変更しない。比較には `LIKE` を使わず、path に使える `_` を wildcard ではなく文字として扱う（percent encode は入力 grammar が拒否する）。

固定ページと CMS の一覧・詳細は公開操作の中で HTML、CSP、hreflang、JSON-LD、埋め込み参照、sitemap・robots・llms を生成し、内容 hash 付きの不変 R2 artifact と manifest を保存する。どの公開もサイトのすべての route を対象にし、CMS の項目公開では新しいCMS公開版を使う。route ごとに描画が読んだ入力の digest を manifest に記録し、入力が前回と同じ route は描かずに前回の生成物を使う（[公開生成物と配信](site-publication-contract.md)）。HTMLが同じURLは、既存の生成物を使う。公開 Worker は登録 host、現在の manifest pointer、manifest、要求された artifact を読むだけで HTML を返す。manifest は hash key ごとに isolate 内で再利用し、host 対応表と公開 pointer は最大5秒だけキャッシュする。通常のページ表示で行う D1 lookup は host 解決と公開 pointer の2つだけで、ページ状態の再照合や manifest 全体の毎回検証はしない。sitemap と llms.txt は本文を読まず、目録の URL と metadata から生成する。

共有 origin の URL は `/s/{siteSlug}/`、独自ドメインは root または任意の `pathPrefix`（例 `/guides`）で公開する。`managed_site_hosts` が host・path prefix・noindex・主 host の唯一の正本で、公開時の canonical、サイト内 URL、sitemap、hreflang、JSON-LD、redirect、公開 runtime はすべて接頭辞を1回だけ付ける。空文字は root、空でない値は `/` から始め、末尾 slash・query・fragment・重複 slash・`.` / `..`・backslash・percent encode の slash を許さない。共有経路 `/s/{slug}`、`/_niho`、`/cdn-cgi` と衝突する接頭辞も許さない。同一 host の root と他 Site の接頭辞、祖先・子孫関係の接頭辞は409 `domain_taken` で拒否し、交差しない兄弟接頭辞だけを別 Site に割り当てられる。主 host でない host（独自ドメインを持つサイトの共有 origin の写しなど）は、行の noindex に関わらず noindex で返し、canonical は主 URL を指す。独自ドメインは `npm run studio:domain:connect` で公開 Worker と Turnstile につなぐ（[手順](site-domain-cutover-runbook.md#新しいサイトに独自ドメインを足す)）。接続状態は GUI の「独自ドメイン」と `niho-edit --studio site-domain-status` に出る（#967）。Studio Worker が保存済みの host と公開パスだけに問い合わせ、公開 Worker の `/_niho/forms/submit` の決まった応答で見分ける。状態は保存しない。GUI のプロジェクト設定は既存の独自ドメイン欄に任意の「公開パス」を持ち、新しい host/prefix を公開前の確認中（その host の `noindex`）で保存する。確認中のあいだだけ「検索に出す」を出す（確認中に戻すときは `niho-edit --studio site-public-save`）。検索に出さない設定は、サイト全体を SEO の「検索エンジン（サイト全体）」（`robotsPolicy`）、ページごとをページ設定に置く（#708）。host 設定を変えたときは、サイトを公開して、HTML と discovery file の URL を更新する。旧 `managed_sites.public_domain` / `public_domain_noindex` 列は新 Worker が参照しない。すべての rollback 対象 Worker から依存がなくなった後に `studio/post-deploy/0026_drop_managed_site_domain_mirror.sql` で削除する。

ページ URL の変更と非公開化は下書きで、サイトの公開で新しい manifest に出る。公開 URL の移動は301 redirectになり、非公開ページは manifest と sitemap から外れる。サイト全体の公開履歴から戻すときは、対象 release の manifest pointer だけを切り替える。HTML は immutable、ブラウザーには `Cache-Control: no-cache` と ETag を返し、一致する `If-None-Match` には304で応答する。noindex host では HTML、SEO file、redirect、404、公開 runtime に `X-Robots-Tag: noindex, nofollow` を付け、robots は全体をDisallowし、sitemapとllmsの一覧は空にする。

固定ページ、CMS binding を持つページ、CMS route、sitemap・llms は公開 manifest から配信する。CMS の項目の公開も同じ静的生成経路を使い、失敗があれば CMS 公開 pointer と manifest pointer の両方を切り替えない。サイト共通設定だけの再生成では route の `lastmod` を維持する。画像の幅別変換と、1サイトへの複数の独自 host 登録は対象外。

公開時、固定ページと CMS の結び付けを持つページ（一覧・詳細）の本文と共通の枠にある同じ Site へのリンクは、表示中のページの言語に合わせる。標準の CMS 静的 route（`/cms` 以下）は対象外。別の言語の公開ページへのリンクは、言語の接頭辞を除いた path が同じページ（`/about` と `/en/about`）が表示中の言語で公開中なら、そちらへ向け、query と hash は保つ。対応するページが無ければ元のリンクのまま。`hrefLang` を持つリンクは言語切替で、表示中のページに対応する、その言語の公開ページへ向け、無ければ出さない（[site-styles-contract.md](site-styles-contract.md)）。対応の判断は公開中かどうかだけで、noindex は見ない。リンク先の言語版を公開・非公開にした公開で、そのページを指す他のページも同じ公開で変わる（リンク先の対応は route の入力として記録する）。文書の `href` は変えない。

公開SEO出力は `/s/{siteSlug}/sitemap.xml`、`robots.txt`、`llms.txt`。ページ文書の metadata から canonical、robots、OG、title、description を出し、同じ path の翻訳が公開済みの場合だけ hreflang を付ける。公開応答は description・画像 alt・英語本文中の日本語（ページと別の言語の `lang` を持つ要素の中は除く）、同じ言語の公開ページと重複する title/description、ページまたは CMS route が見つからないサイト内リンクを警告として返す。CMS route を取得できないときは警告の対象から外す。サイト名、説明、既定 OGP 画像、所有権確認タグ、組織 JSON-LD、robots 方針、GA4 を含む SEO 設定は公開許可設定と同じ版で管理し、GUI と `niho-edit --studio site-seo-read` / `site-seo-save` から読み書きする。ページとCMS項目のURL redirect は Studio GUI または `niho-edit --studio site-redirects-read` / `site-redirects-save` で管理し、実在するページ・CMS項目URLの個別パスを指定する（wildcard不可）。一覧は下書きで、サイトの公開で manifest に出る。公開中のページの移動時に自動作成した redirect も同じ一覧へ反映する。CMS の公開が作る転送（項目の URL 変更・詳細テンプレート）は一覧に入れず、公開のたびに CMS の release から合成する。旧データの取込みと95 URLの実サイト受入は未完了で、#489の残りとして扱う。

### 埋め込みと計測の設定

オーナーはプロジェクト設定の「公開配信」で iframe と画像・動画の HTTPS origin をそれぞれ登録する。origin は URL の正規化後に完全一致させる。新しい Studio サイトの `frameOrigins` は `['*']` で始まり、HTTP とページ自身の origin を除くすべての HTTPS origin の iframe を許可する。公開時の CSP には、そのページが実際に使う origin だけを追加する。読み込み先を絞る場合は `*` を個別の origin に置き換える。画像・動画、JavaScript、通信の origin は別設定で、初期状態では外部から読み込まない。カレンダーなどの公開 URL はエディターの「外部URL」から追加する。SEO設定には GA4 測定 ID とサイト共通 metadata を保存する。設定は下書きで、次のサイトの公開で生成物へ反映する。

`GET /api/projects/{projectId}/sites/{siteId}/editor/public-settings` は `{ settings: { frameOrigins, resourceOrigins, seo }, version }` を返す。同じ URL への `POST` は `{ settings, expectedVersion }` を受け、版が古ければ 409 を返す。SEOだけを編集する `GET` / `POST /api/projects/{projectId}/sites/{siteId}/editor/seo-settings` は `{ settings, version }` を返し、同じ `public_policy_version` をCASに使う。CLI は `site-seo-read` で `{ settings, version }` を読み、編集したsnapshotを `site-seo-save --json` に渡す。古いWorkerとの互換性のため、GA4測定IDは既存public policyにも同じ値を保持する。計測を設定したサイトでは、`noindex` のページも含め、広告連携を無効にした Google tag を読み込む。最初の画面の表示を優先するため、計測の設定（`config`）は HTML の中で先に積み、`gtag.js` はページの `load` の後に1回だけ読み込む。`gtag.js` は読み込んだ時点で積んだ設定を処理し、page_view を1回送る。読み込む前に離脱した閲覧は計測されない。GA4 を外す場合は `seo.ga4MeasurementId: null` を指定する。

Studio のプロジェクト名と Studio 上のサイト名は、オーナーが `GET /api/edit/v2/sites/{siteId}/operations/site.identity.read` と `PUT /api/edit/v2/sites/{siteId}/operations/site.identity.save` で読み書きする。読取結果は `{ projectName, siteName, version }`、保存入力は `{ expectedVersion, projectName, siteName }`。保存は `sites.identity_version` を使って名前の組を同時に更新し、古い版は 409 を返す。CUI は `site-identity-read` / `site-identity-save` を使う。公開ページのSEO用サイト名は別設定で、未設定の場合はStudio上のサイト名が公開時の既定値になる。
ページとCMS項目のURL redirect は `GET` / `PUT /api/projects/{projectId}/sites/{siteId}/editor/redirects` で `{ redirects, version }` を読み書きする。`PUT` は `{ redirects, expectedVersion }` を受け、redirect専用版で競合を検出する。保存全体を一つのD1 batchで置き換え、manifest は書き換えない。配列要素は `{ locale, fromPath, toPath }` で、転送元はサイト内で一意。パスは固定ページまたはCMS項目URLの個別パスを指定し、wildcardは使えない。GUIは追加・一覧・削除を行い、CLIは `site-redirects-read` で取得したsnapshotを `site-redirects-save --json` で保存する。ページパス変更時もredirect版を進めるので、古いsnapshotの一括保存で自動作成redirectが消えることはない。

SEO settings の `robotsPolicy: "noindex"` はページの robots meta、`X-Robots-Tag`、`robots.txt`、sitemap/llmsの一覧に反映する。noindex時の `robots.txt` はクロールを許可し、ページの noindex 指示をクローラーが読めるようにする。sitemap と llms の一覧は空にする。既定OGP画像と任意の `favicon` は、同一hostのroot-relative URL、または `resourceOrigins` に登録したHTTPS originだけを使う。`favicon` はページの `meta.favicon` が無いページの favicon と apple-touch-icon に使い、未設定なら項目ごと省く。組織データは検証済みの値からJSON-LDを生成し、所有権確認タグの内容はHTML属性としてescapeして出力する。鎌倉の旧公開経路は移行完了まで従来設定を維持する。

トップ以外の公開ページの `BreadcrumbList` は、同じ言語のホーム、URL の上位階層にある公開ページ、表示中のページを順に並べる。名前にはサイト名、ページ一覧名、CMS 詳細では項目から解決した title を使う。CMS 詳細の直上には、詳細の `basePath` にある一覧ページを使う。サイト全体を `noindex` にした検証用の公開では祖先に noindex ページも含める。通常の公開では noindex の祖先を外し、2項目以上あるときに出力する。

ページの CSP には、そのページで使う承認済みリソースの origin と必要な専用 JavaScript の URL を入れる。外部画像（`srcSet`、動画の poster、favicon、OG画像を含む）と外部動画は `resourceOrigins` に登録されたものだけが HTML に出る。CMS の一覧・詳細でも、公開素材 manifest と同じ許可リストを照合する。書体は文書で指定されたファミリー名を使う。文書に書体ファイルの URL を指定する入口はない。書体ファイルは、サイト共通スタイルの `fonts` に定義し、`resourceOrigins` の範囲の定義をサイト共通の外部 CSS（`/_niho/fonts.css`）にまとめて、その family を使うページだけが読む（[サイト共通スタイル契約](site-styles-contract.md#web-フォントfonts)）。

ファビコン（ページの `meta.favicon` とサイトの SEO 設定の `favicon`）は URL の文字列のまま、GUI では画像で選ぶ（ページの「詳細」とプロジェクト設定の「サイトの情報」）。選んだ Studio 素材の公開 URL（`{PUBLIC_SITES_ORIGIN}/_niho/assets/{id}.{ext}`、本文の Studio 素材と同じ形）を保存する。公開では本文に URL で置いた素材と同じく、この Site の素材だけを許し、CSP の画像に共有の公開 origin を入れる（独自ドメインでも同じ）。設定の保存（GUI と `niho-edit --studio site-seo-save`）は、許可した origin のほかに、origin が `PUBLIC_SITES_ORIGIN` と完全一致するこの形の URL だけを受ける。どの Site の素材かは公開のときに確かめ、合わなければ `<link rel="icon">` にも CSP にも出さない。

GA4 の測定 ID を設定したページだけ Google タグを読み込む。最初の計測の前に広告用ストレージ、広告向けデータ送信、広告のパーソナライズを無効にし、Google シグナルもタグ全体で無効にする。CSP は GA4 の計測用の接続先を許可する（`script-src` に `*.googletagmanager.com`、`img-src` に `*.google-analytics.com`・`*.googletagmanager.com`、`connect-src` に `*.google-analytics.com`・`*.analytics.google.com`・`analytics.google.com`・`*.googletagmanager.com`）。Google タグは測定 ID ごとに送信先の host を変えるため、一部だけを許可すると、その測定 ID の計測が CSP で止まる。標準操作の runtime と NIHO フォームの runtime は別々に必要なページでだけ読み込む。NIHO フォームは iframe 内で送信し、親ページの CSP は `form-action 'none'` を維持する。[ManagedEmbed の保存・公開契約](managed-embed-contract.md)

### フォーム

ページに置いたフォーム（`form` と `label`・`input`・`textarea`・`select`）から送信でき、届いた内容を通知先へメールで送る（owner 2026-12-02、#731）。**送信内容は保存しない。** D1・R2・KV・Queue・Worker のログのどこにも残さない。

- 通知先は公開設定の `forms.notifyEmails`（1〜5件。表示名・改行を含まないアドレスだけ）。owner だけが変えられ、版は公開設定と同じ。反映はサイトの公開。GUI の「公開設定 › フォームの通知先」と `niho-edit --studio site-public-save`（`forms`）で保存し、「テスト送信」・`site-forms-test` で保存済みの通知先へ確認のメールを送る。
- 送れる部品は input の text・email・tel・search・radio・checkbox、textarea、select。メールの項目名は `label`（radio は `fieldset` の `legend`）の文字、無ければ name。ファイル・パスワードの欄、同じフォーム内の name の重複、送信ボタンの無いフォーム、31以上の欄、通知先や Turnstile の site key の無いサイトは、公開を止めて理由を返す。Studio の追加メニューには、送れない部品（ファイル・パスワード・検索・確認入力）と、それを含む Form3 を出さない。
- 公開時、route ごとにフォームの欄の一覧（name・種類・項目名・必須・選択肢）と完了ページの path を manifest に記録する。完了ページは `formCompletionPageId` の、同じ言語の公開中のページ。無ければフォームの場所に決まった文を出す。
- フォームのあるページだけ、head に `#nw-forms-config`（site key・送信先・フォーム ID の JSON。実行しない）と、信頼済みの runtime を置く。CSP は `script-src` と `frame-src` に Turnstile の `https://challenges.cloudflare.com`、`connect-src` に `'self'` を足し、`form-action 'none'` は保つ。
- runtime は Turnstile を送信ボタンの前に置き、サイトの接頭辞の下の `POST /_niho/forms/submit` に `{ path, formId, fields, turnstileToken }`（32 KiB まで）を送る。サーバーは同じ origin からの要求だけを受け、公開 manifest のフォームの一覧だけで1回検査する（知らない項目・必須・選択肢・メールの形式・長さ。1行 200 字、電話 30 字、複数行 5,000 字）。Turnstile は siteverify の成功・hostname・action を確かめる。接続元 IP ごとに1分5回まで。
- 通知メールの宛先は通知先だけで、送信者には送らない（自動返信はしない）。件名はサイト名とフォーム名だけで、入力値を入れない。返信先は、フォームの email の欄が1つだけのときのその値。メールを送れなければ 503 `delivery_failed` を返し、画面は入力を残す。再試行の列は持たない。送信 API が受け付けた後の不達は検出できないので、テスト送信で確かめる。

既存ページの埋め込みとカルーセルを標準描画へ移す手順は [鎌倉専用ブロックの移行](kamakura-block-migration.md)、移行元の版と素材を検証サイトへ保存する手順は [鎌倉サイトの取込](kamakura-site-import.md) を参照する。

## CLI認証

既存外部ホストと、operatorが明示的にgrantを設定済みのStudio-native siteは、従来のAccess service tokenと期限付きD1 grantを使える。新規Projectにservice grantがない場合は、Cloudflare Accessでmember本人が取得した短時間のapplication tokenを `cf-access-token` headerで受ける。Workerはブラウザと同じAccess JWT署名・issuer・audience・期限・subject・email検証を再利用し、さらに現在のD1 membershipへ固定する。人の CLI は `NIHO_EDIT_TOKEN` を明示するか、`cloudflared` が保存したtokenを利用できる。サイト移行ではAccess Service Authと専用 `site.migration-import` grantを使える。このgrantは owner が対象Project/Siteだけに委任し、期限をService Tokenに合わせ、取込後に削除する。ページ編集・公開のgrantには変換されない。

無人処理には目的・対象siteごとのAccess Service Tokenと最小限のD1 grantを使い、Secret Managerで保管する。Cloudflareは1年を既定とし、期限なしも許可する。期限なしの固定secretを避け、期限付き発行と計画的な更新・secretローテーションを選ぶ。token期限の更新にはAccess Service Tokens Write相当のCloudflare API権限が要るため、その権限を通常のniho-edit環境へ渡さない。

niho-editのJSON結果はtoken、service credential、Access subjectを標準出力へ含めない。cloudflaredがログイン時に表示する一時URLは認証情報なので、チャット・Issue・ログへ貼らない。操作IDを使う共通 API は、同じ actor・対象サイトの再送と異なる内容での操作ID再利用を区別する。取得手順は [Studio CLI](studio-cli.md) と [CloudflareのCLI向けAccess手順](https://developers.cloudflare.com/cloudflare-one/tutorials/cli/) を参照する。

## 画像ライブラリ

Studio 内サイトは、アップロードした画像をページの画像・背景・OG 画像と、CMS の image / gallery 項目・本文に使える。参照は `{ provider: "studio-upload", id: "img_<24 文字>" }`。

- 保存: バイト列は非公開 R2 `CMS_OBJECTS` の `sites/{siteId}/assets/{sha256}`、メタデータは D1 `managed_site_assets`。同じサイトに同じバイト列を上げると、同じ素材を返す。
- 形式と上限: JPEG・PNG・WebP・AVIF・GIF（SVG は不可）。1 枚 20 MiB まで。`Content-Type` と先頭バイトの形式が一致すること。`Content-Length` は必須。幅と高さはサーバーで読む（AVIF は null）。
- API: `POST /api/edit/v2/sites/{siteId}/operations/assets.list`、`PUT .../assets.upload`（本文は画像、`X-Asset-Name` は URI エンコードの名前）。一覧は `pages.read`、アップロードは `pages.edit` と同じ権限（grant の種類は増やさない）。`assets.resolve` はアップロード素材も返す。
- 配信: `PUBLIC_SITES_ORIGIN` の `/_niho/assets/{id}.{ext}` を公開 Worker が R2 から返す（`Cache-Control: public, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`）。不明な ID や形式と合わない拡張子は 404。公開 HTML の `src` はこの絶対 URL で、CSP は asset manifest の完全一致で許可する。本文やページに URL で置いた画像も、その Site の素材の記録にある ID なら同じく許可する（`resourceOrigins` の設定は要らない）。別の Site の素材の URL は許可しない。
- 幅別 `srcset`: 環境変数 `PUBLIC_IMAGE_RESIZING=cloudflare` のときだけ、ページの画像に `/cdn-cgi/image/width=W,format=auto/_niho/assets/...` の候補を出す（ゾーンで Image Resizing が有効なこと）。未設定なら原寸の 1 枚。
- 名前と既定の代替テキストの変更: `PUT .../assets.update/studio-upload/{id}`（本文 `{ expectedVersion, changes: { name?, alt? } }`。`pages.edit` と同じ権限）。素材の版は `{sha256}.{変更回数}` で、古い版からの保存は 409、フォルダなど他の項目は 400。取り込んだ画像（`kamakura-source`）は読み取り専用で、出所の `capabilities.editMetadata` は false。GUI の素材の詳細と `niho-edit --studio assets-update studio-upload <id> --json` が同じ経路を使う。
- アップロードした画像（studio-upload）の登録済み合計は1サイト 1 GiB まで。既存分も含めて `managed_site_assets` の登録量を合計する。取り込み画像は対象外。同じサイトに同じ画像を再送しても加算しない。上限に達したサイトでも既存素材を利用できる。新規登録の超過は 409 `{ status: "rejected", reason: "quota" }`。削除は未実装。運営側が上限を変更する場合は `studio/managed-assets.ts` の `SITE_UPLOAD_LIMIT_BYTES` を変更し、検証して配備する。R2 の保存後に D1 の登録が失敗した場合や並行登録で上限に達した場合は、未登録のオブジェクトが残り得る。登録済み画像の総量を制限する仕組みで、R2 全体の課金上限は設けない。

## CMS

公開 URL は既定で `/s/{slug}/cms` 配下です。CMS v2 でコレクションの `pathField` に text field を指定すると、項目詳細の URL はその値を使い、英語では `/en` を前置します。固定ページ・別の CMS 項目・転送との path 衝突は公開計画で拒否します。

Studio-native site の Dashboard にある「CMS」から、初期コレクション「お知らせ」の項目を編集する。owner はコレクションを追加でき、owner と editor は下書き保存、公開、公開の取り下げ、削除、下書きへの復元を行える（予約公開は無い）。公開中の項目は先に取り下げる。初期実装は home の言語を CMS 全体に使う。公開リストは `/s/{slug}/cms` と `/s/{slug}/cms/posts`、詳細は `/s/{slug}/cms/posts/{itemSlug}`。固定ページ用にこの名前空間を割り当てることはできない。ページの詳細テンプレート（CMS bindings の `detail`）が表す項目は、汎用の詳細の URL をテンプレートの URL へ 301 で転送し、sitemap にも載せない。テンプレートのある言語では、テンプレートの絞り込みに入らない項目は汎用の詳細を残す。どこかの言語でテンプレートを使う collection は、テンプレートが無いか非公開の言語では、項目の汎用の詳細を出さない（公開中なら次の公開で外れる。#776）。ページの CMS の一覧と参照の繰り返しのうち詳細へリンクする（`detail-link` を持つ）ものは、その言語に詳細ページ（テンプレートの URL も汎用の詳細も）が無い項目を並べず、件数の上限・「もっとみる」・`noindexWhenEmpty` は除いた後の項目で決める。テンプレートの公開・非公開が変わると、その一覧のページも描き直す（#780）。汎用の一覧は、どこかの言語にテンプレートがある collection と、その言語に案内する汎用の詳細が1件も無い collection では出さない（空の一覧を公開しない）。CMS の入口（`/cms`、`/{locale}/cms`）も、出す一覧（一覧を持たない collection だけなら汎用の詳細）が無い言語では出さない。一覧を持てる collection をすべてテンプレートに譲った言語では、`/s/{slug}/cms` も出さない。テンプレートの公開や取り下げは、その公開で汎用 route に反映する。CMS release はこの route を不変 HTML として生成し、変更項目を読む一覧・詳細 route を描き直して、discovery artifact と一つの manifest pointer 更新で公開する。本文（richText）は段落や見出しの構造のまま描画し、本文の画像は、その Site の素材と `resourceOrigins` の画像だけを出す。詳細の画像とギャラリーは snapshot の公開素材 manifest から描画する。素材付き項目の公開には Site の素材 resolver が必要。既定の Worker に resolver は設定していない。[公開素材の manifest](cms-v2-contract.md#公開素材の-manifest)

Studio の共通編集 API と CLI の経路は [CMS v2 契約](cms-v2-contract.md) を参照する。CMS の保存先は Studio の D1 と非公開 R2 binding `CMS_OBJECTS`。Kamakura などの外部ホストの編集先や権限は各ホストで管理する。個人情報・予約台帳・資格情報などは CMS に保存しない。

### PageDocument との結び付け

通常一覧の表示件数は25件まで、`search`・`refine`・`map`・`more` 付き一覧は500件まで（[件数の上限と「もっとみる」](cms-v2-contract.md#件数の上限ともっとみる)）。対象が500件を超える公開は静かに切り詰めず失敗し、0件でも runtime は件数と0件説明を表示する。

一覧は任意の `search: { inputNodeId, statusNodeId, emptyNodeId, fieldIds }` を持てる。検索入力は繰り返しの外の `input[type=search]`（送信しないため form 外に置けるが、可視のラベルに一致する `aria-label` は必須）、件数と0件の説明も繰り返しの外の単純なテキスト要素に結び付ける。フィールドは同じ collection の text・longText・richText・select・tags・slug だけ。公開時にその release の値だけから escape 済みの検索文字列を生成し、SSR の一覧は全件残す。JavaScript 無効時は検索入力を disabled のままにする。公開 runtime は `?q=`、NFKC、大小文字の吸収、空白区切り AND で同じ HTML の項目を `hidden` にし、一覧ごとの DOM scope・件数の `aria-live`・0件表示を更新する。下書き・参照先・別 Site の値を検索のために追加取得しない。GUI は既存の CMS list editor、CLI は `apply --cms-bindings` で同じ sidecar を編集する。

CMS bindings が生成した画像の参照は、ページ公開版が固定する CMS snapshot の公開素材 manifest から解決する。公開ページで実際に参照され、サイトの配信設定が許可した素材を renderer に渡す。CSP に登録するのも、ページ内で使う素材の origin に限る。

Studio の PageEditor は CMS list と detail を `CmsPageBindingsDocument` sidecar でページ要素へ結び付けます。sidecar は `managed_page_versions` の当該 revision と一緒に保存し、固定ページの公開版は不変 CMS `releaseId` と `schemaRevision` を固定します。公開 HTML はその release の項目だけから描画し、後から行う CMS 保存・schema 移行は過去の公開ページを書き換えません。CMS release の公開では、該当する CMS route と discovery artifact を生成し、CMS の公開版とサイト manifest pointer を一つの D1 batch で切り替えます。固定ページの明示的な公開は別操作で、その時点の CMS release を固定します。

詳細の結び付けは、項目の公開 URL の親になるパスを任意の `detail.basePath` で指定できます。項目の URL は `basePath`（省略時はそのページのパス）に `/{slug}` を付けたものです。`basePath` は `/` でも `/cms` 配下でもなく、末尾に `/` を付けない通常のパスです。指定すると詳細ページ自身のパスは公開 URL に影響せず、同じパスに一覧の固定ページを置けます。`basePath` を変えて公開すると項目の URL が移り、旧 URL は 404 になります。旧 URL を残すなら、`site-redirects-save` などで転送を足します。固定ページ・転送一覧の転送元・別の言語の CMS の URL と、項目の URL が重なる場合は、公開時に 422 `invalid_cms_binding_values` で拒否します。応答の `message` に、重なった URL と相手を書きます。Studio の画面はこの文を表示し、`niho-edit publish` は 422 `validation_failed` の `reason` として出力します。設定は取り込みと `apply --cms-bindings` で行い、Studio の GUI には入力欄がありません。

同じコレクションの詳細を別々の URL 配下へ出す場合は、任意の `detail.filter` で複数選択の選択肢を指定できます。`{ fieldId, includes }` は選択肢を含む項目を公開し、`{ fieldId, excludes }` は値が空の項目を含め、その選択肢を含まない項目を公開します。詳細のプレビューも同じ条件を使います。結び付けは、原文の言語のページと訳の言語のページのどちらでも、GUI と `niho-edit --studio` で追加・変更・公開できます。訳のページの一覧とプレビューには訳の下書き（訳の無い欄は原文の値）を出します。

詳細の結び付けは、任意の `detail.seo` で head を項目ごとの値にできます。`{ title?: string[], titleSuffix?: string, description?: string[], image?: string[] }` で、配列は field ID を 1〜4 件、順に見て最初の空でない値を使います（title・description は文字の field、image は image 型の field）。`titleSuffix`（1〜60 文字）は、`title` の先頭以外の field の値を使ったときだけ後ろに付きます（`title` に 2 件以上が必要）。title がどれも空ならテンプレートのページの題名のままです。description がどれも空なら本文の冒頭の抜粋（項目の最初の richText、無ければ副題以外の最初の長文）を使い、テンプレートのページの説明は使いません。title にサイト名は付けません。title は 300 文字で切ります。description と抜粋は約 120 字で切り、切ったときは「…」を付けます。一覧と関連記事のカードで collection の副題（`subtitleField`）に結び付けた文字が空なら、同じ抜粋を出します。`hideWhenEmpty` もこの値で判定します。OG 画像の代替文は title です。テンプレートの構造化データに Article があれば、`headline`・`image`・`url`（詳細の URL）が項目の値になります。

Article の日付と書き手は、`detail.seo` の `datePublished?: string[]`・`dateModified?: string[]`（datetime 型の field）と `author?: { fieldId, organization?: { fieldId, includes } }` で項目の値から出します。
- 日付の field は、配列の順に最初に値のあるものを使います。`datePublished` は日付の field、無ければ CMS release の項目を初めて公開した時刻（`firstPublishedAt`）です。`dateModified` は、値が変わって公開した時刻（`contentModifiedAt`）と更新日の field の遅いほうで、どちらも無ければ `datePublished` と同じ値です。`datePublished` より前にはしません。どれも無ければ出しません。
- `author.fieldId` は参照の field で、参照先の先頭の項目の題名を `author.name` にします。参照先が `organization` の複数選択に選択肢を持てば `Organization`、持たなければ `Person` です。
- 書き手が無い項目は、サイト設定の組織（`#organization`）を書き手にします。組織があれば `publisher` も組織です。
- どの値も release の項目とサイト設定だけから決めるので、項目の値を変えずに公開し直しても HTML は変わりません。

GUI に編集画面はなく、`niho-edit --studio` の結び付けか取り込みで設定します。

Studio の「ページ設定」で「団体の紹介」「人物の紹介」を選ぶと、CMS 詳細で `ProfilePage` が出ます。`meta.structuredData` の ID はそれぞれ `profileOrganization` と `profilePerson` で、`mainEntity` は `Organization` または `Person` です。名前・説明・画像は項目の `detail.seo` を反映した title・description・OG 画像を使います。名前は項目の値が空ならテンプレートの題名、説明は上の順で決め、説明と画像にはサイト設定の既定値も適用します。URL は項目の公開 URL です。

Studio の固定ページ設定では `localBusiness`・`faqPage`・`place` も選べます。`LocalBusiness` と `Place` はページの題名・公開 URL・説明を使い、住所など文書にない値は生成しません。`FAQPage` は本文の `<details>` にある `<summary>` を質問、残りの本文を回答として出します。質問か回答が空の組は含めません。

編集 preview は actor、site/page、page version、CMS schema revision、選択した item と参照先 item の各 revision に結び付いた5分・一回限り token を使い、公開配信や履歴へ下書きを含めません。schema 移行計画は保存中の全 page bindings を検査します。固定ページの公開要求は detail slug ごとの path を現在の固定ページ・予約 URL・CMS route と照合します。CMS image の公開表示は素材 manifest と配信を含む #379 / #380 完了後に有効になります。

## CMS の公開と復旧

Studio の CMS 一覧は、現在の定義と項目の値が公開版と一致する項目を「公開中」と表示する。同じ値を保存し直した場合も、表示と未公開の変更一覧が一致する。CMS の定義が変わったときは、新しい定義での公開が必要な項目を「変更あり」と表示する。

デザインエディタの CMS 一覧とライブプレビューは、同じ言語の公開版の順序に下書きの値を当てはめ、未公開の項目を後ろに加えてから、その一覧の表示条件と並び替えを適用する。並び替える値が同じ項目は元の順序を保つ。公開前の確認は公開と同じ入力を使い、詳細ページの URL を含めて表示内容を確かめられる。特定の項目を選ぶプレビューは詳細テンプレートから開く。

GUI の「公開する」（日本語と英語の画面のどちらも）と CLI の `cms.publish-now` は、その項目の日本語の下書きと、英語の訳がそろっていればその英語を、ページの公開と同じく公開要求の中で、公開版の切替と同じ1つの batch で公開まで終えます（言語ごとの release を同じ確定で切り替える。最大500項目の release も同じ。#528）。英語が無い・そろっていない・公開できないときは日本語だけを公開し、理由を応答の `warnings` に返します（英語は公開の必須にしない）。自動翻訳がつながった Studio は、英語に直すところがあれば公開の後で自動で訳して公開します（[自動翻訳](cms-localization-contract.md#studio-native-の自動翻訳)。項目の「公開」の横の「▾」で項目ごとに外せます）。日本語が公開中の版と同じなら、英語だけを切り替えます。英語だけを公開する入口と予約公開はありません。日本語を取り下げると（公開計画から外すと）、その項目の英語も同じ確定で公開中の版から外します。GUI の「非公開にする」の確認は、英語があるときだけ「英語のページも非公開になります。」を足します。日本語を直して英語が古くなったときは、公開中の英語を残し、公開の知らせには控えめな一文（「英語は更新していません。」）だけを添えます。訳がまだ無い項目では何も添えません。英語の画面では「日本語の方が新しい」の印で分かります。失敗したときは何も変えず、公開できない入力は理由と URL、版の競合と保存先の障害はそれぞれの理由を返します。GUI は完了と失敗の理由を公開ボタンの近くに出します。CMS の一覧と項目の画面は、鎌倉と同じコレクション画面（`CollectionWorkspace`）を使います（#678）。一覧は表（状態・公開日時・最終更新）と絞り込み・検索、項目は上部の 1 段に言語の切り替え・状態・「…」・「公開する」、自動保存です。項目の画面は STUDIO と同じく、中央にタイトルと本文（リッチテキスト・ギャラリー）だけを置き、ほかの欄は型で右の欄（プロパティ）へ置きます（定義の `placement` が `hidden` の欄は隠したまま。#910）。新しく作った項目（GUI の「新しく書く」と CLI の `cms-create`）には 8 文字のアドレスを付け、書き始めからプレビューを開けます。読込・保存・作成・公開は共通の編集 API の `cms.*`、取り下げ（「…」の「非公開にする」）と削除は CMS v2 の公開計画と `cms.items.remove` を使います（`studio/managed-cms-adapter.ts`）。公開中の項目の削除は、取り下げてからごみ箱へ移します。項目の値は、本文をリッチテキスト、選択肢と参照を名前、タグを札、日時を日付と時刻で編集します。本文の書式の道具は常には出さず、文字を選ぶと書式の帯（見出し・小見出し・太字・斜体・引用・リンク）が浮かび、空の段の「＋」か「/」で段の種類（見出し・箇条書き・番号付き・引用・区切り線・目次・画像・埋め込み）を選びます。本文への画像は、公開の素材の許可と合わせるまで受け付けず、画像は画像の欄から選びます。画像の欄の「画像を選ぶ」は、上げた画像の一覧から選ぶか新しく上げる小さな画面を開きます。項目の「英語」は、訳文の画面を同じ項目の中に出します。英語の画面の「公開する」も、日本語の画面と同じ項目の公開を呼び、日本語と英語を1回で出します。訳を確認する工程はありません。入力を空にすると訳を消します。一覧の見出しの「⚙ 設定」から、オーナーはコレクションの定義を、全員はごみ箱を開きます。定義は、コレクションの名前と一覧の URL（並び順・タイトルと項目の URL と一覧の説明に使う欄は「そのほかの設定」）と、フィールドを1行ずつ（名前・種類・必須・並べ替え・削除。補足・種類ごとの設定・「項目の画面に出さない」は「詳細」）編集し、「保存」の1回で反映します。全項目を新しい定義へ移せないときだけ理由と入力欄を出し、削除や種類の変更で値が消える・変わるフィールドは保存ボタンの近くに出します。移行用の欄などは「項目の画面に出さない」（`placement: "hidden"`）で隠し、値は保ちます。API キー・表示位置・選択肢 ID・利用できる操作・画像の欄などは GUI に出さず、保存しても値を保ちます（変えるときは CLI の `cms-schema-save`）。一覧と状態は、画面を開いたとき・保存の後・画面に戻ったときに読み直し、更新のボタンは置きません。公開の後は応答の項目を使い、読み直しを待ちません。英語を出さなかった理由は、公開の知らせに添えます。予約公開は無く（owner の決定）、予約の操作（`cms.schedule.*`）は 410 `operation_removed` を返します。

CLI からの項目公開は `cms.publish-now` に項目版と operation ID を渡す1要求で公開まで終えます（日英。応答は公開後の項目・切り替えた言語 `locales`・`warnings`）。同じ actor・ID・入力の再送は同じ結果を返します。`cms.operation-status` と `cms.release.status` は、互換のため受領記録の結果だけを返します。取り下げ・定義移行は CMS v2 の各操作で扱います。項目の公開は、公開中の版・release・URL 表を要求の中で1回ずつ読み、英語の公開中の項目も1回だけ読み、新しい訳の版だけを書きます。

- 項目の revision は `sites/{siteId}/items/...` に不変オブジェクトとして置く。release（`sites/{siteId}/releases/{releaseId}.json`）は、項目ごとの `{ collectionId, itemId, revision, contentDigest, path, firstPublishedAt?, contentModifiedAt? }` の一覧と、定義・route table・転送・公開素材の digest だけを持つ。項目の公開する値・定義・route table の予約・転送・公開素材は、内容の SHA-256 をキーにした不変の blob（`sites/{siteId}/cms/content/{sha256}.json`）として1回だけ保存し、読むときに digest と照らす。D1 state は最後に公開した release の route table revision を保持し、route table はその release から読む。CMS の計画時はStudioで管理する固定・予約 pathと組み合わせた現行版を作り、release に保存する。R2 の条件付き PUT により、同じキーの内容を上書きしない。値を内包した旧形式の release も読める。
- release の項目の時刻は、同じ言語の前回の公開の release と、項目の公開する値で比べて決める（revision では比べない。定義を移行した後は、前回の値を新しい定義に移してから比べる）。前回の release に無い項目だけを両方とも公開の時刻にし、前回にあった項目は前回の時刻を引き継ぐ（値が変わった項目は `contentModifiedAt` だけを公開の時刻にする）。旧形式の release と取込の release の項目は時刻を持たないので、その次の公開で初期の時刻を決める。初期の時刻は、その collection の詳細テンプレートが Article の公開日・更新日に割り当てた field の値（更新日が無ければ公開日）、無ければ前回の release を公開した時刻（`managed_cms_releases.released_at`）。時刻は、記事の構造化データの日付、CMS 詳細の `lastmod`（`contentModifiedAt`）、CMS 一覧の `lastmod`（並ぶ項目の最大。時刻の無い項目を含む一覧は従来どおり）、Studio の CMS 一覧の公開日時（その項目を最後に公開した時刻 `contentModifiedAt`。時刻の無い項目は release を公開した時刻）に使う。
- 項目 blob のキーは site、actor、operation ID、入力 digest、項目の識別子から決まり、R2 書込みの応答が不明でも同じ要求は同じ blob を再利用する。D1 に参照が確定していない blob は公開されない。
- オブジェクト保存後に、D1 batch で同一世代への CAS、revision の登録、受領記録、監査を確定する。CMS の公開は、公開物を作った後、公開版の pointer の CAS と CMS の state の CAS を同じ batch で確定する（`publishCmsRelease`）。公開版の切替はすべて `commitPublication` を通し、成立したときだけ `afterPublish` を1回呼ぶ。
- Studio Worker に定期処理（Cron）は無い（#528）。公開は要求の中で終わり、予約公開は無い。期限の切れた確認・プレビュー・一覧のトークンは、同じサイトで次のトークンを作るときに消す。`managed_cms_outbox` は使わない。outbox を使う Worker（この変更より前の版）が切戻しの対象から外れた後に `studio/post-deploy/0033_drop_managed_cms_outbox.sql` で削除する。`studio/wrangler.json` の `triggers.crons` は空の一覧で、配備で Cron を外す。
- サイトごとに、復元可能な削除済み項目を含めて500項目、D1で確定したR2履歴は100 MiBまで。公開計画には最大500項目と25,000件の明示転送を指定できる。公開時は、release の一覧と、公開中の release（公開中の版と CMS の state の同じ言語の release）が参照しない内容の blob だけを書き、その大きさを履歴サイズに算入する。項目を1件直した公開で増えるのは、その項目の内容と一覧だけ。API本文は `cms.items.save` が128 KiB、`cms.release.plan` が4 MiB、その他の操作が64 KiBまで。値を持つ release は最大2 MiB（確認計画にも収まる大きさが必要）。確定済み履歴を自動削除する期限はなく、上限到達時は新規保存が409になる。未確定の孤立オブジェクトは公開にも使用済み容量にも含めない。
- 旧CMSの公開画像URLを移行した安定参照は、`sites/<siteId>/migration/legacy-assets.json` に保存するサイト専用manifestから解決する。manifestは非公開R2に置き、対象サイトに属する `kamakura-source` 参照だけを読み取る。画像ファイル自体は既存の公開URLから配信し、manifestが無い参照は公開できない。

### エクスポートと復元演習

1. 管理リクエストの書込みを停止した隔離環境で、D1を `wrangler d1 export <DB> --output studio.sql` で書き出す。同じ時点の非公開 R2 bucket の `sites/` を、権限を限定した S3 互換クライアントで全件コピーし、キー、サイズ、SHA-256 の一覧を付ける。wrangler の `--local` または `--remote` は対象環境を明示する。SQL と R2 のコピーは同じ復元セットとして暗号化し、CMS の書込み再開より先に照合する。期限付きのトークン行が含まれるため共有範囲を運用担当者に限定する。[D1 のエクスポート](https://developers.cloudflare.com/d1/best-practices/import-export-data/) [R2 の S3 API](https://developers.cloudflare.com/r2/api/s3/api/)
2. 新しいローカルまたは隔離 D1 に `wrangler d1 execute <DB> --file studio.sql --local` で読み込む。別の非公開 bucket に元のキーのまま R2 オブジェクトを戻し、サイズ・ハッシュと `managed_page_versions` / `managed_page_operations` / `managed_cms_revisions` / `managed_cms_releases` が参照するキーを照合する。確認用の設定で D1 と bucket をバインドする。
3. CMS の下書き API と公開一覧・詳細を読み、公開中と最新下書きが異なる場合はその状態が保たれていることを比較する。別サイトの snapshot / preview を表示できないこと、既存操作IDの受領記録が引けることを確認する。
4. ローカルの自動演習は `node --test test/studio-managed-sites.test.mjs`。テストは SQLite と条件付き PUT を検証する R2 fixture を同じ時点でエクスポートし、別インスタンスへ復元して公開 HTML、snapshot、下書きの revision を比較する。実際の Cloudflare リソースは利用しない。
