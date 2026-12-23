# 独自ドメインの追加と、鎌倉サイトの本番切替

## 新しいサイトに独自ドメインを足す

まだどの Worker も使っていないドメインを、Studio 内サイトにつなぐ手順です。別の Worker が使っているドメインを移すときは、この節ではなく次の「鎌倉サイトの本番切替」を使います。

1. ドメインの zone を、公開 Worker と同じ Cloudflare アカウントで有効にします。別のアカウントで管理するドメインには対応していません。
2. サイトの owner が、プロジェクト設定の「独自ドメイン」か `niho-edit --studio site-public-save` でドメインを保存します。GUI では、公開前の確認中（検索に出さない）で始まります。
3. 運用端末で release と同じ環境設定を読み込み、予定を確かめてから実行します。Wrangler のログインを使い、`CLOUDFLARE_API_TOKEN` は使いません。

   ```sh
   npm run studio:domain:connect -- --hostname www.example.com
   npm run studio:domain:connect -- --hostname www.example.com --apply
   ```

   `--apply` が無ければ何も変えません。実行すると、フォーム用の Turnstile のウィジェットにホスト名を、公開 Worker に Custom Domain を足し、証明書の発行を最大3分待ちます。既存の割当てと DNS record は上書きせずに止まります。
4. 「独自ドメイン」が「接続済み」になったら、サイトを公開します。canonical・sitemap などの URL が新しいドメインになります。
5. PC とスマホで主要なページを確かめます。フォームがあるサイトは、公開ページからテストの内容を送り、通知先に届くことを確かめます。
6. 確認が済んだら、「検索に出す」を押します。

`/guides` のようにパスで公開するドメインには、Custom Domain を足しません。ドメイン全体が公開 Worker に向き、ほかのページが表示されなくなるためです。今のサーバーから公開 Worker へ、そのパスの GET と POST を転送します。POST を転送しないと、ページは表示されてもフォームを送れません（接続状態の `forms` が `blocked` になります）。

外すときは、Studio の「独自ドメイン」を空にして保存し、サイトを公開します。その後、Cloudflare Dashboard で公開 Worker の Custom Domain と、Turnstile のホスト名を外します。

## 鎌倉サイトの本番切替

鎌倉サイトの最終 export を Studio-native の本番 Site へ取り込み、全量を公開してから、Cloudflare に登録済みの hostname binding が使う Worker を新しい公開配信 Worker に付け替えます。hostname、DNS 値、Worker 名、Cloudflare の zone / account 情報は公開リポジトリへ記録しません。

この手順では既存の hostname binding を使います。Route pattern、Custom Domain、DNS record は作り直さず、binding の Worker 割当てだけを切り替えます。

### 事前条件

- Studio-native Site に鎌倉の全ページ・CMS 詳細・日英・素材が入り、検証用 host で確認済みであること。取込・確定は[鎌倉サイトの取込手順](kamakura-site-import.md)に従います。
- `npm run studio:public:release` が成功し、新しい公開配信 Worker が検証用 `workers.dev` host から HTML を返すこと。このコマンドは検証用 Worker を配備して smoke を行い、独自 hostname の binding は変更しません。
- `npm run studio:public:production:release` が成功し、本番公開配信 Worker の main SHA・traffic 100%・version 付き asset smoke を確認済みであること。このコマンドは Worker version だけを更新し、custom domain、route、DNS binding は変更しません。
- 同じ検証 Site の全量公開で、公開権限のある CLI による所要時間、公開を失敗させた場合の旧版の維持、履歴からの復元を確認します。スタッフ本人が GUI から、AI が CLI から固定ページと CMS 項目の編集・公開を試します。英語の手動公開・画像・フォーム・計測も確認し、結果を [#491](https://github.com/niho-life/niho-web/issues/491) に集約します。フォームはテストデータを使います。
- Studio の host 設定に、本番 hostname が path prefix `/`・主 host・`noindex=false` で登録され、検証用 host は `noindex=true` で登録されていること。
- 作業前に現在の hostname binding の種類・pattern と、割当て中の旧 Worker を非公開の運用記録へ控えること。DNS の type / name / target / proxy / TTL も控え、作業中は変更しません。
- 最終 export と対応する SHA-256、素材の checksum、取込先 Site を非公開の作業先で特定できること。

### 切替

#### 1. 鎌倉の編集を止める

1. 鎌倉の編集者へ最終 export の作業開始を伝え、編集を止めます。
2. 未公開の下書きや英語の共通枠など、公開版へ含めるか破棄するかを確定します。
3. export の完了から切替の受入完了または切戻しまで、鎌倉側の編集を再開しません。

#### 2. 最終 export を作る

1. 編集を止めた状態で、鎌倉サイトの移行用 read-only export を一度だけ実行します。公開版・確定した下書き・CMS・翻訳・素材を同じ時点から取得します。
2. export JSON と元素材を非公開の作業先へ保存し、export JSON の SHA-256 と素材の checksum を記録します。
3. 出力内容・警告・素材対応を確認します。export の後に変更が必要になった場合は、その export を本番へ入れず、編集を止めた状態で新しい最終 export を作り直します。

#### 3. 本番 Site へ取り込み、全量を公開する

1. [取込手順](kamakura-site-import.md)の plan で最終 export を検査し、エラー・未解決素材・競合がないことを確認します。
2. 同じ export、SHA-256、素材、対応表を使って本番 Site へ apply し、全項目を取り込んでから finalize します。検証用 host は `noindex=true` のままにします。
3. 非公開の移行対応表に記録した対象ページの `meta.structuredData` を確認します。`FAQPage` は質問と回答が本文の `<details><summary>` で対応していることを確認します。取込後に必要なページの修正は、この切替で公開するページと版を非公開の記録に控えます。
4. 本番 hostname が主 host、検証用 host が noindex のままになっていることを確認します。公開用 Site SEO の `robotsPolicy` を `index` に設定し、組織情報や OGP 画像を最終値にします。
5. フォームは本番の親 origin と公開 path の接続参照を用意し、対象ページに設定します。手順3の修正と合わせ、`niho-edit --studio ... changes` で未公開の変更の一覧を確かめます。選択を省略した `publish` は一覧の全件を出します。切替で出すページ・共通設定を選択するか、一覧の全件を確認してから公開します。独自ドメインの接続は保存時に効き、HTML の基点は `public-domain` を選んだ公開で更新します。
6. 本番 Site で `niho-edit --studio ... publish` を実行し、保存した本番ドメインと SEO 設定、手順5のページをまとめて公開します。ドメインの設定（主 host）はすぐ効き、canonical などの HTML はこの公開で本番ドメインになります。完了結果の `elapsedMs` と変更 URL 件数を記録します。
7. 現在の公開目録と保存済み生成物を照合し、本番向け canonical・日英の hreflang・sitemap の URL と `index` 方針を確認します。検証用 host は別途 HTTP で確かめ、応答に `X-Robots-Tag: noindex, nofollow` が付き、`robots.txt` がクロールを許可し、sitemap と llms.txt が空であることを確認します。

#### 4. Worker を付け替える

1. Cloudflare Dashboard で切替対象の主 hostname binding を開きます。Route の場合は同じ pattern の Worker 割当てを新しい公開配信 Worker へ変更します。Custom Domain の場合も同じ hostname の割当てを新しい公開配信 Worker へ移します。副 hostname はこの切替に含めず、旧 Worker 側の撤去手順で扱います。
2. hostname、Route pattern、DNS record は変更しません。既存 binding を編集できない場合は、旧 Worker から外して同じ設定で新 Worker へ直ちに付け直します。
3. 非公開の運用記録で、新 Worker が対象 hostname に割り当たったことを確認します。

### 切替後の受入確認

運用端末で本番 hostname と代表 URL を設定します。実値や URL 一覧は非公開の運用記録に置きます。

```sh
PUBLIC_HOST=example.com
curl -fsSI "https://${PUBLIC_HOST}/"
curl -fsS "https://${PUBLIC_HOST}/" | rg -i 'canonical|hreflang|application/ld\+json'
curl -fsS "https://${PUBLIC_HOST}/robots.txt"
curl -fsS "https://${PUBLIC_HOST}/sitemap.xml" | rg -F "https://${PUBLIC_HOST}/"
```

- トップ、日英の固定ページ、CMS 一覧・詳細、フォーム完了などの代表 URL が `200` を返し、未公開 URL は `404` になる。
- HTML が `Content-Type: text/html` と ETag を返し、本番 hostname に `X-Robots-Tag: noindex` が付かない。
- canonical・hreflang・JSON-LD・robots.txt・sitemap.xml が本番 hostname を使い、preview hostname を含めない。
- HTML の承認済み画像が取得でき、画像変換と応答形式が期待どおりである。
- フォームと許可した埋め込みをブラウザーで操作し、CSP が必要な読み込みを許可する。
- 対象 hostname の binding が新 Worker を指し、検証用 host の `noindex=true` が維持されている。

受入結果、切替時刻、export の SHA-256、公開 URL 件数、割当て先 Worker は非公開の運用記録へ残します。実値を公開 Issue やこの文書へ転記しません。

### 切戻し

5xx、主要ページ・画像の欠落、誤った canonical / sitemap、フォームや埋め込みの障害を確認したら、Cloudflare Dashboard の同じ hostname binding で Worker の割当てを旧 Worker に戻します。Route pattern、Custom Domain、DNS record は変更しません。

1. binding の Worker を記録しておいた旧 Worker へ戻します。
2. 本番 hostname のトップと主要 URL が旧サイトから返り、旧サイトの canonical・robots.txt・sitemap.xml が復旧したことを確認します。
3. 新しい Studio Site、公開物、最終 export は調査用に保持します。原因を直し、検証用 host で受入をやり直すまで再切替しません。
4. 旧 Worker の復旧確認後、鎌倉の編集を再開できます。

### 旧ホストの撤去

切替直後の受入と切戻し経路の確認が済んだら、旧サイトの編集・再ビルドを止め、旧配備と Studio の鎌倉中継の撤去を続けて行います。切替前に最終 export の再読込と checksum を確認し、旧保存先は読み取り専用のアーカイブとして保管します。撤去前に、新サイトの画像・ダウンロード・フォームが旧 Worker に依存していないことを、生成物と配信応答で確かめます。撤去の作業は [kamakura-site #492](https://github.com/niho-life/kamakura-site/issues/492) と [niho-web #492](https://github.com/niho-life/niho-web/issues/492) で扱います。

Cloudflare の画面名や binding の操作は変更される場合があるため、作業時は公式の [Custom Domains 手順](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) と [Routes 手順](https://developers.cloudflare.com/workers/configuration/routing/routes/) を確認します。
