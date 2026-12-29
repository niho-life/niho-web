# 公開生成物と配信

Studio-native site の公開出力を、編集・書込みを持つ Studio Worker と read-only の公開 Worker に分けます。公開操作が作った HTML と manifest を R2 に保存し、公開 Worker は D1 の現在の manifest pointer と R2 の生成物を読んで返します。

## 現在の縦切り

- 固定ページと CMS route を公開すると、版付き R2 正本または CMS release snapshot から HTML とサイト共通の SEO 出力を生成し、HTML・sitemap・robots.txt・llms.txt と manifest を内容 hash 付きの R2 key で保存します。[ページ正本と操作](studio-managed-sites.md#ページ正本と操作)
- 公開の入口は、サイトの公開（`site.publish`）と CMS 項目の公開（`publishCmsRelease`）の2つです。サイトの公開は、選んだページを下書きで描き、ほかのページは公開中の版から作ります。共通設定（SEO・公開許可）・styles・転送も選択した変更だけ下書きを使い、CMS は公開中の release のまま描きます。選択を省略した API 呼出しは全変更を公開します。CMS 項目の公開は、その release だけを差し替え、ページ・共通設定・styles・転送は公開中の版のまま作ります。どちらの公開も、サイトのすべての route を対象にします。route ごとに、描画が読んだ入力（ページの版、CMS の項目・一覧・定義・素材、ページの目録の対訳・リンク先・パンくず・フォームの完了ページ、素材と寸法、本文に URL で置いたその Site の素材、埋め込みの接続、共通設定・スタイル・基点、事業所の情報、ページが使う書体の family ごとの定義、描画のコードの版）の名前と digest を manifest の route（`inputs`）に記録し、次の公開で今の入力の digest が同じ route は描かずに前回の生成物を使います。描画は公開1回の入力をまとめて読んだ後に行い、D1・R2 を読みません。描画のコードの版は、固定ページ・CMS の公開生成とページ正本の読み取りに使うコードの bundle（依存コードと公開 runtime の版を含む）の hash です。描画の版が変わった後の最初の公開ですべての route を描き直します。Studio の画面や管理 API だけの変更では、以前の生成物を再利用します。その公開で公開するページは、入力が同じでも描いて SEO の検査を返します。HTMLが同じURLは既存の生成物を参照し、共通設定の再生成では sitemap の `lastmod` を維持します。CMS 詳細の `lastmod` は、表す項目の値が変わって公開した時刻（release の項目の `contentModifiedAt`）です。CMS の一覧（一覧を持つ固定ページと汎用の一覧）は、並ぶ項目のその最大で、固定ページは同じ版のあいだ前回より戻しません。別の項目の公開で CMS release が変わり、同じ公開で枠や共通設定が変わっても、値の同じ項目のページは前回の `lastmod` のままです。時刻の無い項目（旧形式の release）は、表す項目の版が変わったときだけ変えます。
- CMS の予約公開を含む release は、CMS release pointer と公開 manifest pointer を同一 D1 batch で更新します。生成に失敗した URL があればどちらも切り替えません。
- manifest は、その公開の版の記録として、公開中のページ（`pages`：ページ・言語・revision・ページ自身の公開 path・一覧用の題名・使った CMS release）、言語ごとの CMS release（`cmsReleases`）、共通スタイル・公開設定・公開ドメイン・転送一覧（`redirectVersion`）の版を持ちます。未公開の変更一覧は、これらの版と D1 の下書きの版を比べて作ります。`redirectVersion` の無い manifest は、転送一覧に未公開の変更があるものとして扱い、次のサイトの公開で記録します。`pages` には route の無い項目0件の詳細テンプレートも入ります。Studio は「公開中か」「公開中の版はどれか」（未公開の変更一覧、次の公開の土台、CMS の一覧の公開状態）をこの記録だけで決め、D1 の公開記録や CMS の state、公開 route からは逆引きしません。サイト全体の復元は manifest pointer を切り替えるだけで、次の公開も復元した版から作ります。`pages` を持たない古い manifest では、Studio が D1 からこれまでと同じ規則で組み立て、次に書く manifest から `pages` を持たせます。
- サイト専用の独自ドメインのルートで公開するとき、manifest の各 route は、HTML が実行する Site JavaScript を順序付きの `scripts: [{ sha256 }]` で持ちます。公開は同じ Site の登録 object を `managed-sites/{siteId}/artifacts/{sha256}.js` に不変保存し、route の script を `</body>` の直前へ `type="module"` で挿入します。公開 Worker は現在の manifest のいずれかの route が参照する SHA だけを `{prefix}/_niho/scripts/{sha256}.js` から immutable 配信し、それ以外と別 Site の SHA は404にします。rollback は manifest pointer の指し直しだけで、HTML・CSP・scripts・`siteStylesVersion` を同じ公開版へ一緒に戻します。
- 取込で公開版を確定しただけで一度も公開していないページは、manifest の版には入りません。次のサイトの公開と移行の公開がその版で描き、公開の変更一覧では公開済みとして扱います。
- manifest は、公開中の書体 CSS の sha256（`fontStylesheet`）を持ちます。公開 Worker は版の無い `/_niho/fonts.css` でこの CSS を返します。書体 CSS を作らない公開は前回の値を引き継ぎます。
- 公開 Worker は manifest を読むとき、知らない項目を無視し、知っている項目だけを形まで確かめます。後の版の Studio が項目を足しても、切り戻した公開 Worker が配信を続けられます。言語ごとの CMS release（`cmsReleases`）は形だけを確かめ、配信には使いません。公開中のページ（`pages`）と route の入力の記録（`inputs`）は読まずに捨てるので、項目が増えたり崩れたりしても配信は止まりません。Studio は `pages` を形まで厳密に確かめ、崩れていれば旧形式として扱わずに公開を止めます。`inputs` が崩れた route は、記録が無いものとして次の公開で描き直します。
- 公開設定（`publicPolicy`。埋め込み先・素材の配信元・SEO）も同じく、manifest の写しも D1 に保存した設定も、知らない項目を無視して読みます。書込みの入力（サイト設定の保存）は、今までどおり項目の完全一致で確かめます。公開に使う設定を読めないときは、GA4・SEO・CSP を落としたまま公開せず、理由を返して公開を止めます。
- 登録 JavaScript の CSP は `script-src` に現在の host と prefix の `/_niho/scripts/`、owner が公開設定へ登録した `scriptOrigins` を加え、通信先は `connect-src` に `connectOrigins` を加えます。公開設定の保存は GUI・CLI とも未変更のキーを保持し、owner だけが変更できます。完成した CSP が2048文字を超えた場合は理由を返し、manifest pointer を切り替えません。共有ライブプレビューは応答の CSP を固定値に置き換えるため、この上限では止めません。
- 共有 origin（`/s/{slug}/`）、パスを分けて使うドメイン、検証用 host と2種類のプレビューでは、登録 JavaScript を配信しません。旧版や復元した公開物にも配信時の制限を適用します。
- 公開 Worker は、公開 HTML に操作用の属性があるときだけ、固定の共通コードを本文末尾に追加します。ボタンの `data-copy` は値をコピーし、`data-niho-hero` が画面から外れると `data-niho-to-toc` のリンクに `data-shown="true"` を設定します。`data-niho-thread-line` の SVG 内の path は `data-niho-hero-seal` から `data-thread` の区間を通り、`data-niho-closing-seal` までスクロールに合わせて描きます。動きを減らす設定では線全体を表示します。
- 共通コードは既存の公開物にも適用し、CSP にはその SHA-256 だけを追加します。コードの版を HTTP の ETag と配信キャッシュに反映します。専用ドメインで登録 JavaScript を使うページと、Studio の選択内容・共有ライブプレビューでは追加しません。
- サイトの公開の結果には変わった URL・処理時間・SEO 警告を含めます。SEO の検査は、その公開で下書きから描いたページにかけます。Studio は公開したページと警告を表示し、`niho-edit --studio publish` の JSON 応答は警告一覧を保持します。変更の無いサイトの公開は、描いた route も変わった URL も0件です。
- slashの有無だけが異なる公開URLは正規routeへ `301` で転送し、query stringを保ちます。HTMLを入力にする単独の検査関数は [公開HTMLのSEO検査](managed-html-seo-checks.md) を参照してください。
- `managed_site_publication_state` の manifest pointer は D1 の version を条件に更新します。pointer が変わっていた公開は `409` になり、保存済みの古い manifest で新しい公開を上書きしません。
- `managed_page_publications` に HTML key、digest、manifest key、path、Content-Type、CSP を保存します。公開記録を書くのは、下書きから公開したページと、公開中の版を描き直して route の公開物が変わったページだけです。公開中の版で描き直すだけのページ（CMS の公開・サイトの公開で未公開の変更が無いページ）は、ページの下書きの版を条件にしないので、そのページの下書きの保存と競合しません。版の復元は下書きを作るだけで、公開記録も manifest も書きません。
- sitemap と llms.txt は、本文を読み直さず、目録のURL・タイトル・説明から作ります。転送が応答するパスの route は配信されないので、sitemap・llms.txt と、題名・説明の重複の検査に含めません。
- リバースプロキシで公開するサイトのホームを末尾スラッシュなしにする場合は、管理 Worker の `PUBLIC_SLASHLESS_ROOT_URL` に公開 URL（例 `https://docs.example.test/guides`）を設定してサイトを公開します。主 URL がこの値と一致するサイトのホームに対して、canonical・サイト内リンク・sitemap・llms.txt がこの表記を使います。リバースプロキシは両方の表記を同じ公開ホームに中継します。
- llms.txt は、`# サイト名`、`> サイトの説明`、`## 基本情報`（公開設定の事業所 `localBusiness` の名称・所在地・アクセス・営業時間・料金の概要・定員・電話・地図・URL と、組織の SNS。事業所が無いサイトは、組織 `organization` の正式名・所在地・電話・URL）、ページを言語ごとに固定ページ（「ページ」・英語は「Pages (English)」）と CMS のコレクション名の節に分けた `- [題名](URL): 説明` の一覧です。CMS 詳細の route は公開目録にコレクション名（`collection`）を持ちます。エスケープはリンクの書式を壊す文字（`[` `]` `(` `)` `\`）と行頭の記号だけです。
- 検証hostまたはサイト全体をnoindexにしたhostは、ページと応答headerに `noindex, nofollow` を付け、`robots.txt` はクロールを許可します。クローラーがページの noindex を読める状態を保ち、sitemap と llms の一覧は空にします。noindex応答にも本文に対応する ETag を付けます。robots.txtでURLを拒否すると、クローラーが noindex を確認できずURLだけ検索結果に残ることがあります（[Google Search Central](https://developers.google.com/search/docs/crawling-indexing/robots/intro)、[noindexの適用条件](https://developers.google.com/search/docs/crawling-indexing/block-indexing)）。
- `managed_site_hosts` は hostname と path prefix を site に結び付けます。root・祖先・子孫の割当て競合は、owner と `public_domain_version` の CAS と同じ D1 batch の admission update で再確認し、競合時は batch 全体を no-op にします。path の比較は文字列の長さと `substr` で行い、`LIKE` の `_` wildcard に依存しません（percent encode は入力 grammar が拒否します）。verification host には `noindex=1` を保存し、200・304・307・404・503 の全応答に `X-Robots-Tag: noindex, nofollow` を付けます。
- PageDocumentのroot-relative URLは常にSite内の論理pathです。公開時にそのSiteのprefixを1回だけ付けます。論理path自体がprefixと同じsegmentを持っていても省きません。完成した公開URLを直接指定するときはHTTPSのabsolute URLを使います。
- 共有 origin `/s/{slug}/` を同じ Site の正規 host/prefix として reverse proxy する場合だけ、`GET` / `HEAD` は `X-Niho-Public-Base: https://example.com/guides` を受け付けます。公開 Worker は、共有 host が有効で Project が archive されていないこと、指定値が同じ Site の有効な primary `hostname + path_prefix` と完全一致すること、現在の manifest の `publicBaseUrl` も完全一致することを確認します。preview origin、別 Site、未登録・部分一致・非 primary、query / fragment / credential / 末尾 slash / encoded path を含む指定、他 method は拒否します。domain 設定だけを変えて未公開なら503です。検証後は共有 URL の論理 path と query を正規 base へ写し、既存の manifest route・redirect・404・runtime・discovery・CSP・noindex 処理へ渡します。応答は同じ header を ACK し、`Vary: X-Niho-Public-Base` を付けます。通常の共有 alias は従来どおり noindex と空の sitemap のままです。proxy 側は固定した base を送って ACK の完全一致を確認し、`X-Robots-Tag` を削除しません。
- 公開 manifest の明示した固定 redirect は、同じ path に公開 route がある場合も優先します。ただし転送先が大文字小文字の正規化で同じ公開 routeへ戻る場合は、301ループを避けるためその routeを返します。CMS の path 変更で旧 path が新 URL として再利用される場合は、CMS 公開時に旧 redirect source を除きます。転送一覧（D1）は下書きで、保存しても manifest は書き換えません。サイトの公開は、転送一覧と、CMS の release の転送・詳細テンプレートへの転送を合成して manifest に書きます。同じ転送元では CMS の転送が一覧の転送より優先します。CMS 項目の公開は、公開中の manifest の転送（一覧から出したもの）を引き継ぎ、CMS の転送を作り直します。
- 公開 route も転送も無い `.html` 付きのパス（移行前のサイトの `/index.html`・`/about.html`・`/en/index.html`）は、拡張子（と末尾の `/index`）を外したパスへ 301 で転送します。外したパスに転送があればその転送先へ、無ければ公開 route（大文字小文字だけが違う route を含む）へ、1回で転送します。どれも無ければ 404 です。クエリは保ちます。
- HTML は `Cache-Control: no-cache` と digest の ETag を返します。検証hostもETag再検証を使います。
- 公開画像は、許可済みメディア origin の JPEG / PNG / WebP / AVIF に限り、HTML に `width=auto,format=auto` の fallback URL と幅別の `srcset` を出します。`sizes` は、遅延読み込みの画像では `auto, …`（ブラウザが実際の表示幅で候補を選ぶ）、それ以外は画像の節点の幅から見込みます（幅の段ごとに、幅が px ならその値、ほかは `100vw`）。`picture` の `source` も、`img` と同じ幅別の候補と `sizes` にします。幅別候補は 320〜2560 CSS px で、Client Hints を使わない iPhone などでも表示幅に応じた画像を選べます。画像そのものの幅が素材の記録（移行した素材の目録・Studio に上げた素材・CMS の公開素材）で分かるときは、それより狭い候補と、その幅ちょうどの候補だけを出します（変換は拡大しないため、広い候補はブラウザに画像を小さく描かせる）。Studio に上げた画像は、PNG・JPEG・GIF・WebP・AVIF の寸法を上げたときに記録します。`loading="lazy"` が明示された画像を除き、本文の最初の画像には `fetchpriority="high"` を付けます。ページに `main` があれば本文は `main` の中で、その前（共通の枠のヘッダーなど）の画像は最初の画面に出るため、遅延読み込みも優先度も付けません。それ以外の画像には指定がない場合 `loading="lazy"` と `decoding="async"` を付けます。URL で置いた画像（CMS の本文など）に `width`・`height` が無ければ、同じ URL の素材（移行した素材の目録・Studio に上げた素材・CMS の公開素材）の寸法を出し、読み込み前に縦横比を決めます。明示された `loading` と `decoding` は保持します。GIF と許可外 origin は変換しません。[独自ドメインの切替と切戻し](site-domain-cutover-runbook.md)
- 背景画像（`backgroundImage`）は、変換できる画像なら幅別の版を持ち、画面の幅の段（〜480・〜840・〜1280・それ以上）ごとに `image-set()` で画素密度 1・2 に合う版を選びます（3 倍の画面も 2 倍の版。背景では差がほとんど見えず、読む量だけ増えるため）（`url()` は image-set を読めないブラウザ向け）。段の規則はその背景画像を指定した段の規則の直後に出すので、より広い段で作者が指定した背景画像が常に勝ちます。`main` の最初の背景画像は `<link rel="preload" as="image" fetchpriority="high">` で段ごとに先に読み、`main` より前（共通の枠のヘッダー）の背景画像はそのまま読みます。それ以外の背景画像は `data-nw-lazy-bg` を付け、head の小さな script（CSP は hash で許可）が画面の 1 画面分手前で外すまで読みません。script が動かなければ、従来どおりすべて読みます。
- 公開HTMLは編集画面のキャンバスと同じく `body` の余白を 0 にし、閉じた `details` の `summary` 以外を隠します（`details` に `display` を指定しても開閉が効くようにするため）。共通の枠のあるページの reset は [サイト共通のスタイル](site-styles-contract.md) のとおりです。
- 公開HTMLの既定フォントは `system-ui` と日本語の OS フォント fallback です。サイト共通スタイルの `fonts` の定義は、公開時にサイト共通の CSS にまとめ（公開 manifest の `fontStylesheet` が sha256 を指し、版の無い `/_niho/fonts.css` が返す）、ページ（枠を含む）がその family を参照するときだけ `<link>` で読みます（[サイト共通スタイル契約](site-styles-contract.md#web-フォントfonts)）。参照が無いページは `font-src 'none'` です。公開 Worker は、その Site の公開物として保存済みの CSS だけを返します。
- 公開時に、ページ（枠を含む、解決後の文書）でサイトの `fonts` の family ごとに描く字を集め、HTML の公開物の横（`<HTML の sha256>.font-text-v<版>.json`。集め方を変えたら版を上げる。`{ "v": 1, "families": { "<小文字の family>": "<字>" } }`）に保存します。和文の書体をサイトで使う字だけに絞る材料です。配信はしません。family は親から継承し、ノードと文字スタイルの base に書体があれば継承を切ります。幅ごとの書体と family の並びに含まれる family にも数えます。部品の props と、画面に出る属性（placeholder・value・label・alt）の字も入れます。
- 公開 Worker は host 対応表と公開 manifest pointer を isolate 内で最大5秒保持します。配信は選んだ目録のルート・公開設定・生成物を使用します。HTML artifactはhost origin・site ID・manifest publication ID・本文digestを含むCache API keyで再利用し、NIHO接続先の解決応答はcacheしません。
- `studio/public-sites.wrangler.json` が公開 Worker の entry point です。Studio と同じ D1/R2 bindings を読みます。Worker のコードにはD1/R2書込み操作を置きません。Cloudflare binding自体のread-only権限は別途強制できません。
- フォームの送信（#731）だけは、公開 Worker が `POST {サイトの接頭辞}/_niho/forms/submit` を受け、公開 manifest の route の `forms` で検査して、通知先へメールを送ります（binding `FORM_EMAIL`・`FORM_RATE_LIMIT`、secret `TURNSTILE_SECRET_KEY`）。送信内容は保存せず、D1/R2 への書込みも持ちません。共有の公開 origin と独自ドメインを Studio Worker が返す間は、Studio Worker も同じ関数で受けます。
- `studio:build` は公開 Worker 用 `dist/public-sites` に `/_niho/` の hash 付きランタイムと、その版の無い写し（`niho-embeds.js` など）だけを生成します。公開 Worker は hash 付きの許可形式だけを静的 asset binding 経由で返し、その名前を `immutable` で返します。配備の後、次の公開までのページが参照する前の版の名前（この配備に無い hash）には、同じ種類の今の版を `no-cache` で返します（#777）。版の無い名前そのものは返しません。Studio の dashboard asset は公開配信用 directory に入りません。

`PUBLIC_SITES_PREVIEW_ORIGIN` を Studio Worker に設定すると、新規 managed site の hostname/path prefix が `noindex=1` で登録されます。公開 Worker 側にも同じ origin を設定すると、D1 障害時を含む未登録hostのエラー応答にも noindex を付けます。公開hostの割当ては Cloudflare の Custom Domain/Route と合わせて行います。

共有下書きプレビューは、Studio の編集 Worker が返す別機能です。`LIVE_PREVIEW_ORIGIN` に Studio 管理、公開サイト、`PUBLIC_SITES_PREVIEW_ORIGIN` と異なる専用 HTTPS custom hostname を設定し、Worker secret `LIVE_PREVIEW_SECRET` を設定します。Studio release はこの hostname の route と secret 要件を追加します。プレビューは公開 manifest を使わず、現在のページ・CMS・サイトスタイルの下書きを読みます。HTML と応答は `noindex`・`private, no-store` で、公開 Worker と共有検証 Worker の配信には影響しません。実際に有効化する前に、hostname の DNS/Cloudflare custom domain と secret を用意してください。

## ページと言語・共通変更の選択公開

公開対象を選ぶ入口は、既存の右上の「公開」と `site.publish` にまとめます。未公開変更一覧の各ページと言語、共通変更を選びます。GUI の最初の選択は開いているページだけで、共通変更は選んだときに含めます。「すべて選択」で全件を選べます。

### 次の公開版を決める規則

| 対象 | 使う版 |
| --- | --- |
| 選択したページと言語 | 現在の下書きの本文・ページ固有 SEO・URL・公開範囲・CMS binding |
| 未選択で公開中のページと言語 | 現在の公開 manifest が記録する revision・path・公開範囲 |
| 未選択で未公開のページ | 公開目録に追加しない |
| 選択したサイト共通変更 | 対応する下書きの版 |
| 未選択のサイト共通変更 | 公開 manifest に記録された版 |
| CMS 項目 | 公開中の release。CMS の定義を選ぶ場合は公開中の値を新しい定義へ移す |

選択はページ ID と言語で識別します。題名や URL だけで対象を解決しません。公開版の `pages.title` は一覧用の短い題名を保持し、HTML の SEO タイトルと区別します。この値の無い過去の manifest は、従来の描画と同じページカタログの題名で補い、次の公開版に記録します。過去に記録されなかった題名の履歴は復元しません。対象の重複、別 Site、存在しない対象、空選択、未知の共通変更 ID は入力で拒否します。ページの下書きの保存と公開を分ける現在の契約を保ち、公開に選ばなかった下書きは次の編集と公開で使います。

サイト共通の枠・書体・SEO・配信許可・転送・CMS の定義は、未公開変更の一覧の共通変更として選びます。共通変更を公開する場合は、公開中の他ページも影響範囲に含めます。他ページの本文の版は、そのページが選ばれているかどうかで決まります。公開に必要な未公開の共通変更がある場合は、理由を返し、対象の選び直しで解決します。

ページを移動する場合は、そのページの旧 URL から新 URL への転送も同じ公開に含めます。別ページの移動による下書きの転送が混入しないようにします。対訳リンク・パンくず・フォームの完了ページ・CMS 詳細 URL・sitemap・llms の目録は、今回の公開版の URL と文書から作ります。

### 公開内容のプレビュー

`site.publication-preview` は `site.publish` と同じ選択と `expectedVersion` で公開内容を準備し、専用 origin の確認 URL を返します。選択を反映したページ・共通設定・CMS・転送を組み立てる処理を確定公開と共有します。確認 URL からサイト内を移動しても同じ組み合わせを表示します。未公開ページが選ばれていればそのページも確認できます。

公開内容のプレビューを作っても、現在の公開 manifest pointer、ページの公開記録、共通スタイルの公開版、CMS の公開版、公開履歴は変更しません。作成で保存するのは、選択の内容とその指紋を持つ確認用の記録と書体 CSS だけで、ページの HTML と manifest は保存しません。作成では検査と最初に開く1ページの生成だけを行い、ほかのページは開かれたときに確定公開と同じ処理で生成します。期限は最長24時間です。認証した対象 Site の公開権限で発行し、全下書きの共有リンクの発行状態から独立させます。

初回の確認 URL の token は HTTPS の専用 origin で検証し、HttpOnly・Secure cookie に移してから clean URL へ移動します。応答は `noindex`・`private, no-store`・`no-referrer` です。フォーム送信・外部埋め込み・計測を停止し、写真・書体・共通の枠の表示を確認できるようにします。期限切れ・改ざん・対象外 Site・アーカイブ済み Project を拒否します。

閲覧のたびに、記録の指紋と現在の内容を照合します。指紋は、公開中の版と、プレビューに含めたページ・共通変更の版から作ります。含めた内容を直すか公開すると 409 を返し、作成時と違う内容は出しません。含めていないページや共通変更の下書き更新は指紋に含めません。反映する URL の一覧は、ページを生成せずに route の一覧と現在の manifest の記録から作ります。SEO の注意と、開いていないページの生成の失敗は、そのページを開いたときか確定公開で分かります。確定公開では `expectedVersion` を照合し、版が変わっていれば変更一覧を読み直してプレビューを作り直します。生成失敗・検証失敗・版競合があれば公開 pointer を保持します。切替は、既存の全生成物の準備と一括 commit を使います。

メンバーの参加解除時は、共有ライブプレビューを停止し、選択内容のプレビューも失効させます。選択内容の記録は直近の参加解除の監査 ID（`memberVersion`、解除履歴がないときは 0）を保持します。閲覧時に一致しなければ、リンクと cookie のどちらでも 404 を返します。旧記録の `memberVersion` は 0 として扱います。

通常の共有ライブプレビューは、保存済みの全下書きを見る用途で引き続き利用できます。公開内容を比べるときは、公開画面で選んだ内容のプレビューを使います。

## TTFB の比較

`scripts/compare-public-ttfb.mjs` は、同じ route を基準 host と候補 host に順番を交互にして要求し、最初の要求と後続要求の TTFB を JSON で出します。計測は対象地域のネットワークから実行し、`--location` に地域を記録します。

```sh
node scripts/compare-public-ttfb.mjs \
  --baseline https://baseline.example \
  --candidate https://preview.example \
  --path / --path /en/ \
  --warm-samples 10 \
  --location Japan
```

最初の要求は cold isolate の proxy 値として扱います。HTTP だけでは isolate が cold だったことを確認できないため、cold 計測は対象 route がしばらく要求されていない状態から開始し、後続の反復要求を warm 値として記録します。

## 未完了の接続

- manifest の更新は CAS で競合を拒否します。最新manifestと下書きから数回再生成する自動retryは未実装です。
- 翻訳は #485、既存redirectの取込みと95 URLの受入は #489 に残ります。埋め込み・計測の実サイト受入は #486 に残ります。
- CMS 項目の公開は、消した項目の汎用 URL から詳細テンプレートへの転送を、次のサイトの公開まで引き継ぎます。CMS 項目の公開の作り直しは #528 段階4b で扱います。
- 既存の `/s/<slug>/` origin は従来の配信経路を維持します。新しい公開 Worker へ切り替えるhostは、完全なmanifestの受入後に割り当てます。

この契約は、静的ページ・CMS route の生成とmanifest pointerによる公開切替を対象にします。実サイト95 URLの受入は #489 の完了条件として別に確認します。
