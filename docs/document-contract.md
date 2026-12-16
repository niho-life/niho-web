# 文書・描画契約 v1

## 責務と信頼境界

このパッケージは公開用の文書と描画を共有します。管理 UI、保存先、認証・認可、サイトの公開状態、ドメインの所有確認、予約ドメインの業務処理は利用側が所有します。サイトの選択や認可済み revision の決定はこのパッケージを呼ぶ前に完了させます。

入力 JSON は信頼しません。runtime で全体を検証して新しい文書へコピーし、未知フィールドも拒否します。TypeScript の型アサーションを検証の代わりにしません。registry とその React コンポーネントは利用側の信頼できるコードです。registry 内での raw HTML、外部通信、認可、業務判断をこのパッケージが安全化することはできません。

## 文書の識別と互換性

必須項目は `schemaVersion: 1`、`siteId`、`pageId`、`locale`、`revision`、`title`、`tokens`、`body` です。サイト・ページ・ノード・ブロックの ID は英字で始まる英数字・`_`・`-` で最大 80 文字、locale は `ja` / `ja-JP` 等、revision は 1 以上の safe integer とします。title は空白以外を含む 300 文字以内です。任意項目 `meta` にページの公開メタ情報（説明文・OG画像・favicon・noindex・構造化データの ID）を持てます。値の規則と描画側の使い方は [ページ管理・公開情報の契約](page-contract.md) を正とします。`meta` は本文と同じ revision に属し、内容を変えたら revision を増やします。任意項目 `textStyles`（文字スタイル）と `keyframes`（構造化 animation 定義）は下の各節を正とします。

文書契約の非互換変更は `schemaVersion` を上げ、移行処理を明示してから導入します。未知版の暗黙変換は行いません。既存の鎌倉サイトの文書を直接受け入れる形式ではありません。移行時には現行の HTML / CSS を新しい許可リストに対応付ける adapter と視覚確認が必要です。

ノードの `name`、token の `label`、`textStyles`、node style の `textStyle`、文字の見た目プロパティ（`fontStyle` / `textDecorationLine`）、辺ごとの枠線幅（`borderTopWidth` / `borderRightWidth` / `borderBottomWidth` / `borderLeftWidth`）、element の組み込み `icon`・`video`・`embed`・フォーム要素・表・限定 SVG・限定 `data-*`・`formCompletionPageId` は v1 への後方互換な追加で、`schemaVersion` は 1 のままです。入力に無いキーは出力にも付けないため、既存文書の検証結果・直列化・fingerprint・CSS は変わりません。これらのキーを含む文書は、追加前のパッケージでは未知フィールドとして拒否されます。ホストは保存・公開側の検証も新しい commit SHA へ更新してから、新しい編集機能を使ってください。

`@niho/web/core` の挿入・モーション定義は編集時だけの設定で、文書wireには保存しません。挿入結果は既存の `PageNode`、モーション結果は既存の `NodeStyle.base/states/appear` です。定義名、関数、任意JS/CSS、新しい識別fieldは `PageDocument` に加わらないため、この拡張を使わない既存ホストと既存文書の直列化は変わりません。

`siteId/pageId/locale/revision` の組が公開内容を一意に表します。同じ組の内容を変更すると同一 scope の CSS が競合するため、内容更新時は必ず revision を増やします。scope は各値を長さ付きで連結して生成し、他ページ・サイト・revision と衝突しない形にします。`pageScope` は検証済みの ID を持つ文書に対して使います。

## ノード

| type | 内容 | 制約 |
| --- | --- | --- |
| `text` | `text` | HTML として解釈せず React が escape |
| `element` | `id`, `name?`, `tag`, `attrs?`, `formCompletionPageId?`, `asset?`, `icon?`, `embed?`, `style?`, `children` | 安全な HTML タグ・属性のみ。子配列は必須。`formCompletionPageId` は form だけ、`asset`・`icon`・`embed` は下記の閉じた用途だけ |
| `component` | `id`, `name?`, `block`, `props`, `style?`, `slots?` | 登録済み名・許可された primitive props のみ。独自の children は持たない。`slots` は registry が宣言した表示領域ごとの見た目（[業務ブロックの表示領域契約](block-slot-contract.md)） |
| `instance` | `id`, `name?`, `component`, `props?`, `style?` | 下書きだけで使う共通部品の参照。部品ライブラリを渡した検証でだけ受け付け、公開前に通常の element へ展開する（[共通部品契約](component-contract.md)） |

element / component / instance の `id` は文書全体で一意です。element の `attrs.id` は別の HTML ID として同一文書内の重複を拒否します。リンクの `#id` と ARIA の参照先は利用側で揃えます。HTML ID はブラウザ全体の名前空間なので、複数文書を同じページへ置く利用側は document 間でも一意にします。

`name` は element / component / instance に付けられる編集用の名前です。1〜80 Unicode コードポイントで、制御文字は使えません。HTML・CSS・アクセシブルな名前やフォームの `attrs.name` には影響しません。複製した要素と共有文書でも値を保持します。部品を展開すると、インスタンスに名前があれば展開先の root に引き継ぎ、省略時は部品の root の名前を使います。名前は翻訳単位に含めず、訳文は原文の値を引き継ぎます。

タグは `src/types.ts` の `ElementTag`、属性は `src/document.ts` の許可リストを正とします。`a.href` は HTTPS・HTTP・サイト内パス・同一文書内アンカーに加えて、安全な `mailto:` と `tel:` を許可します。HTTP はリンク先だけで、画像・動画・埋め込みの読み込み先は HTTPS に限ります。メール宛先は単一の ASCII メールアドレス、query は重複のない `subject` / `body` のみです。電話番号は数字と `+ ( ) . -` のみを使い、空白・制御文字・改行・バックスラッシュ・危険な scheme は拒否します。mailto の subject / body では通常の空白をパーセントエンコードできます。`img` は安全な `src` か素材参照 `asset: { provider, id }` のどちらか一方と、`alt` が必須です。空の alt は装飾画像として許可します。素材参照の URL は描画時にホストの解決済み map から決め、解決できない画像は描画しません（[素材ライブラリ契約](asset-contract.md)）。`a[target=_blank]` には `noopener noreferrer` を描画時に補います。`source.srcSet` は単一 URL のみを許可します。開閉の `details` / `summary` は JS なしで動く部品として許可し、`summary` は `details` の最初の子だけに置けます（1 つまで。中にリンクや入れ子の開閉は置けません）。`details` の `open` は真偽値です。

各 element は通常の属性に加えて、`^data-[a-z][a-z0-9-]{0,40}$` に一致する `data-*` を最大8個持てます。値は文字列256文字以内です。renderer/runtime が所有する `data-nw` 名前空間（`data-nw` と `data-nw-*`）と Studio の埋め込みの runtime が使う `data-managed-embed-*`、任意 `class` / `className` / `style`、イベント属性は拒否します。値は翻訳単位にせず、複製、言語コピー、部品化、GUI/CLI の保存・公開でそのまま保持します。

### 表

`table` / `caption` / `colgroup` / `col` / `thead` / `tbody` / `tfoot` / `tr` / `th` / `td` を許可します。`caption`（最大1件）→ `colgroup` → `thead`（最大1件）→ `tbody` → `tfoot`（最大1件）の順を守ります。ブラウザーの HTML 解析と描画を一致させるため、`table` 直下の `tr` は拒否し、明示的な section を使います。`colgroup` は `col`、各 section は `tr`、`tr` は `th` / `td` を1件以上持ちます。構造タグを別の親へ置く、構造だけの親へ本文や別タグを置く、順序を入れ替える形は拒否します。

`th.scope` は `row` / `col` / `rowgroup` / `colgroup`、`th` / `td` の `colSpan` は1〜1000、`rowSpan` は0〜65534、`headers` は同じ表の `th[id]` を指す空白区切りのHTML ID参照だけです。`caption` の子孫に別の `table` は置けません。公開・キャンバス・部品展開で同じ検証済み属性を出力し、複製時は `th[id]` と `headers` を一緒に付け替えます。

### 限定 SVG

`svg` の直下（または `g` の内側）に `g` / `path` / `circle` / `ellipse` / `line` / `polyline` / `polygon` / `rect` だけを置けます。図形は子を持たず、SVG内の文字ノードとHTML要素は拒否します。許可属性は座標・寸法、`viewBox`、`d`、`points`、`fill`、`stroke` と安全な `stroke*`、`fillRule`、opacity群、`preserveAspectRatio`、`focusable`、global ARIAです。数値と数値列を有限値として検査し、`d` はSVG path command・数字・区切り文字だけの最大16,000文字です。`fill` / `stroke` は色・`none`・`currentColor` に閉じます。

`use` / `image` / `foreignObject` / `filter` と `transform`、イベント、任意CSS、`url(#...)` を含む参照paintは受け付けません。外部resourceや文書内定義を参照する入口はありません。公開rendererは検証済みの属性名をReactのSVG属性として保ちます。Studio GUIは `svg` 全体だけを1つの画像の箱として選択し、内部図形をレイヤー・直接編集の対象にしません。内部値は文書データとして保持され、CLIの通常のnode操作、複製、言語コピー、部品化、公開で失われません。

組み込みアイコンは `tag: "span"` に閉じた `icon` 名（`arrow-right` / `arrow-left` / `check` / `close` / `plus` / `minus` / `star` / `heart` / `location` / `info`）を持たせます。`role: "img"` と空でない `aria-label` が必須で、children は空です。保存するのは名前だけで、glyph は trusted code のカタログから描画します。`icon` field から任意の SVG path、SVG/HTML、画像URL、classを渡す入口にはしません。独自図形は上記の限定 SVG element、色・大きさ・配置は通常の安全な `NodeStyle`（`color` / `fontSize` 等）で指定します。

`video` は安全な HTTPS / root-relative `attrs.src` か `asset: { provider, id }` のいずれか一方、または編集中のソース未設定状態を持ち、children は空です。asset の配信URLは文書に保存せず、画像と同じ解決済み map から描画時に得ます。`aria-label` または `title` の空でないアクセシブル名が必須です。許可属性は `src` / `poster` / `width` / `height` / `controls` / `loop` / `muted` / `preload`（`none` / `metadata` / `auto`）/ `playsInline` と global allowlist だけです。renderer は未指定の `controls` を true、`preload` を `metadata` として出力し、`autoplay` は受け付けません。未解決 asset とソース未設定の動画は公開出力では省略し、editor の placeholder mode ではそれぞれ「動画を表示できません」「動画を選んでください」と示します。editor の素材選択は ready な `video/mp4` を最低限の対応形式としますが、MIME検査・配信URL発行・保存・認可はホスト責務です。iframe・外部embed・remote code はこの native video 契約に含みません。

VideoWithButton は `tag: "div"` に `interaction: { type: "video-toggle" }` を持たせ、直下に `video` と `button[type=button]` をこの順に1つずつ置きます。button の子は表示文言1件だけで、両要素のID参照や任意コードを保存しません。構造を壊す部分削除・移動は検証で拒否します。描画時は既知のdata属性を付け、native video controlsを残します。公開側で `initializeSitePresentation` を起動するとbuttonが再生・一時停止に結び付き、ボタンの押下状態とラベルが動画の状態に同期します。起動できない場合もnative controlsで操作できます。動画ソースが未設定・未解決ならbuttonを無効にし、公開時は外部要求をしません。

Loop Box は `tag: "div"` に `interaction: { type: "loop-box", speed, pauseOnHover }` を持たせます。`speed` は有限な0〜1000のpx/秒で、0は停止、標準presetは60です。`pauseOnHover` は真偽値です。進行軸と逆方向は別の自由入力ではなく、同じnodeの検証済み`style.flexDirection`（`row` / `row-reverse` / `column` / `column-reverse`）から決まります。childrenは1件以上必要で、Loop Box内に別のinteractionは入れられません。descriptorにHTML、script、selector、keyframes、イベントhandler、任意style文字列、DOM ID参照は保存しません。

前後操作を持つカルーセルは `div` の `interaction: { type: "carousel", binding }` で指定します。`binding.slideIds` は直下の `div` / `article` / `section` の node ID を2〜64件、表示順に渡します。`previousIds`・`nextIds`・`playPauseIds` は、スライドの外に置く同じカルーセル内のフラグメントリンクを指定します。`autoplayMs`（1000〜60000）、`fadeMs`（0〜3000）、`initiallyPlaying`、`loop`、`swipe` は既存の SitePresentation と同じ標準 runtime で処理します。

SSRは元のchildrenを固定track内に1組だけ描き、支援技術から読める正本とします。編集canvasではこの正本を静止したまま選択・編集・dropできます。公開ページとStudio previewで`initializeSitePresentation`を起動すると、runtimeはtrack寸法とviewportから必要な複製数を計算し、resize時にも作り直してWeb Animations APIで無限に流します。`prefers-reduced-motion: reduce`、速度0、未対応APIでは動かさず内容を保持します。ホバー停止が有効ならpointer hover中だけ一時停止します。

runtime複製は`aria-hidden`かつ`inert`で、focus可能要素をtab順から外します。HTML IDとID参照、リンク先、form name、動画・iframe等の読込属性、別runtimeのbinding属性を複製から除きます。画像は元の検証済みsourceを保って表示し、動画・iframe等は追加通信を起こさない不可視placeholderとして寸法だけを保ちます。cleanupはanimationをcancelし、複製、resize・hover・media-query listener、runtimeが加えたinline styleをすべて除去します。runtimeが無い場合も元内容はそのまま利用できます。

### 標準埋め込み

Map / YouTube / Vimeo / Lottie / Facebook / X / Instagram / Blank / 外部URL は `tag: "div"` の element に `embed: { provider, title, source? }` を持たせます。`provider` は `map | youtube | vimeo | lottie | facebook | x | instagram | blank | url` の閉じた値、`title` は空でない300文字以内の1行、`source` は任意です。通常providerの`source`はcanonical URLですが、`blank`だけはホストが登録した小文字英数字・`-`の1〜32文字のkeyです。embed node の `children` は空で、`asset` / `icon` を併用できません。文書から iframe tag、HTML、sandbox、allow、referrer policy、loading、JavaScript、権限要求を渡す入口はありません。provider は挿入時に固定し、editor は `embedSource` と `embedTitle` の専用操作だけで値を更新します。

入力URLは資格情報・port・fragmentのないHTTPSだけを受け、providerごとに次の形へ正規化します。HTTP、`javascript:` / `data:`、制御文字、iframe markupを拒否します。固定providerはそれぞれのhost・path・query以外も拒否し、YouTubeの共有リンクに付く`si`は検証後に取り除きます。

- YouTube は `youtube.com/watch?v=ID`、`youtube.com/embed/ID`、`youtube.com/shorts/ID`、`youtu.be/ID` の11文字IDだけを受け、`https://www.youtube-nocookie.com/embed/ID` を保存します。
- Vimeo は `vimeo.com/数字ID` または `player.vimeo.com/video/数字ID` を受けます。任意の単一 `h` query は安全なunlisted hashとして保持し、`https://player.vimeo.com/video/ID`（必要なら `?h=…`）を保存します。
- Map は `https://www.google.com/maps/embed?pb=...` と、旧形式の `https://maps.google.com/maps?q=...&z=...&output=embed` を受けます。旧形式は `q`（1〜512文字）・`z`（1〜21）・`output=embed` だけを許し、正規の順番で保存します。`/maps/embed/v1` とAPI key方式は対象外です。`pb` は最大16,000文字の共有URL payloadを許し、制御文字とmarkupを拒否して再エンコードします。
- Lottie はLottieFiles Handoff & Embedの `https://lottie.host/UUID/安全なファイル名.json`（または`.lottie`）と、同じURLの `/embed/` 形だけを受け、`https://lottie.host/embed/UUID/ファイル名` を保存します。UUIDはハイフン区切りの16進数1 segment、ファイル名は英数字で始まる英数字・`.`・`_`・`-`だけです。資格情報、port、query、fragment、追加path、percent encoding、別hostを拒否します。
- Facebook は `facebook.com` / `www.facebook.com` の `/{actor}/posts/{post-id}`、`/{actor}/posts/{説明slug}/{post-id}`、`/permalink.php?story_fbid={post-id}&id={数字actor-id}` だけを受けます。説明slugは英数字・`_`・`-` の1〜200文字に限り、保存時に除きます。hostを `www.facebook.com`、末尾slashを無しに正規化した公開投稿URLを保存します。actorは1〜80文字の英数字と連続しない内側の`.`、数字actor IDと数字post IDは最大32桁、opaque post IDは`pfbid`に続く20〜195文字の英数字に限定します。資格情報、port、fragment、未知・重複・順序違いquery、短縮共有URL、写真・動画・group path、dot segment、percent encoding、nested URL、protocol-relative URL、markupを拒否します。plugin URLやiframe HTMLは保存しません。
- X は `https://x.com/{handle}/status/{数字ID}` だけを受け、handleを小文字、末尾slashを無しに正規化します。handleは英数字と`_`の1〜15文字、IDは1〜20桁です。X公式ヘルプが埋め込みをx.comでだけ提供すると案内しているため、`twitter.com`、`www.x.com`、query、fragment、追加path、dot segment、percent encoding、markupを受けず、暗黙変換もしません（[X公式の埋め込み案内](https://help.x.com/en/using-x/how-to-embed-a-post)）。
- Instagram は `instagram.com` / `www.instagram.com` の `/p/{shortcode}` と `/reel/{shortcode}` だけを受け、hostを`www.instagram.com`、末尾slashありに正規化します。shortcodeは英数字・`_`・`-`の1〜64文字です。profile、Story、`/tv/`、query、fragment、追加path、dot segment、percent encoding、markupを拒否します。公式実装が対応を明示する公開投稿とReelだけを対象にします（[Meta公式実装](https://github.com/facebook/meta-embeds-for-wordpress)）。
- 外部URL (`url`) は資格情報・port・fragment・制御文字・生HTMLを含まない公開HTTPS絶対URLを受け、必要なqueryを保ちます。検証と正規化の公開APIは`normalizeEmbedSource("url", value)`です。自動fetch、事前接続確認、権限推測は行いません。

Blank は trusted host code が `createBlankEmbedRegistry({ parentOrigin, entries })` で作る静的registryだけから解決します。registryは最大16件でkey重複を許さず、各項目は`key`、表示用`label`、query・fragment・userinfo・portを持たない固定HTTPS絶対`src`、閉じた`sandbox` mode（`strict` / `scripts` / `forms` / `scripts-forms` / `same-origin` / `same-origin-forms` / `same-origin-scripts` / `same-origin-scripts-forms`）を持ちます。top navigation、popup、download等のtokenはありません。親と同一originの`src`でscriptsとsame-originを同時に許可する設定は拒否します。`parseBlankEmbedRegistry`はJavaScript入力も同じ規則で再検証します。

`PageRenderer` / `SitePageRenderer` と `renderPageToHtml` / `renderSitePageToHtml` は任意の`blankEmbeds`を受け、文書keyがregistryに無い場合はfail closedで外部通信しません。編集canvasは承認済みkeyでも静的案内だけを出し、Studio previewと公開rendererだけがregistryの`src`とsandboxからiframeを作ります。iframeを表示できない場合のため固定URLへの外部リンクを残します。ホストはregistry登録とは別に公開・previewのCSP `frame-src`へ各origin/pathを承認する必要があります。鎌倉では公開ホストとStudioに同じ`public-map` keyを登録し、OpenStreetMapの固定埋め込み先だけを各CSPの`frame-src`へ追加します。BlankはManagedEmbedのprivate参照・解決フローを流用しません。

rendererはsource未設定なら公開HTMLにnodeもiframeも出さず、外部リクエストを発生させません。埋め込みの節点は、節点に `display` や高さの指定が無ければ縦並びの flex で外枠の高さいっぱい（`height:100%`）に広がり、中の iframe と再生部品は flex で伸びます（外枠の高さが % で決まらない flex の中でも埋まる）。公開ページに出る描画部品の固定の文言（元URLのリンク、SNS 投稿の読み込みの案内、動画の再生ボタンの名前など）は、文書の locale が `en` で始まれば英語、それ以外は日本語です。editorのplaceholder modeだけ設定案内を出します。Map / YouTube / Vimeoはsource設定後にnodeの`div`内へtrusted rendererがiframeを生成し、`sandbox="allow-scripts allow-same-origin"`、`loading="lazy"`、`referrerPolicy="strict-origin-when-cross-origin"` を固定します。YouTube/Vimeoのallowとfullscreenもrendererのprovider別定数だけから付与します。

外部URLはrendererで`normalizeEmbedSource("url", source)`を再実行し、一般URLを`data-nw-url-embed-frame=""`付きの`sandbox="allow-scripts"`、`referrerPolicy="no-referrer"`、権限なしのopaque-origin iframeとして描画します。別originから同じoriginへredirectしてもoriginは復元しません。iframeが表示を拒否されても元URLの`noopener noreferrer`リンクを残します。ただし、ホストが埋め込みを許可した origin（`BlankEmbedRegistry.frameOrigins`。Studio の公開では Site の `frameOrigins`）の埋め込みは読み込める前提なので、このリンクを出しません。編集canvasは静的案内だけでiframeを作らず、interactive previewと公開SSRだけがiframeを出します。

NIHO Travelの信頼判定は、正規化後URLのoriginが`https://travel.niho.life`または`https://travel-stg.niho.life`で、pathnameが`/embed/experiences/<slug>/book`（slugは小文字ASCII英数字と内側の`-`）に完全一致する場合だけです。信頼済みホスト設定の `blankEmbeds.parentOrigin` があり、埋め込み先と異なる場合に限り、公開SSRは`sandbox="allow-scripts allow-same-origin allow-forms allow-top-navigation-by-user-activation allow-popups allow-popups-to-escape-sandbox"`、`referrerPolicy="origin"`とし、予約画面のAPI・formとユーザー操作によるStripe遷移だけを許可します。Studio previewは元queryを保って`preview=1`を強制し、同じ別origin条件で`sandbox="allow-scripts allow-same-origin allow-forms"`でtop navigationとpopupを許可しません。一般URLはTravel originへredirectしてもこの権限に昇格しません。親へデータを転送するruntimeやmessage bindingはありません。

NIHOの公開予定表は、同じ別origin条件で `https://niho.life/embed/schedule/<spot>`（spotは小文字ASCII英数字と内側の `-`）に完全一致する場合に、予定表が自身の公開APIを使えるようoriginを保持します。公開SSRでは予定から別タブへ移動でき、Studio previewの権限は `allow-scripts allow-same-origin` です。表示を拒否されない相手なので、元URLのリンクは出しません。元URLのqueryと `referrerPolicy="no-referrer"` を保ちます。

LottieのSSRはcanonical sourceを`data-nw-lottie-source`に持つwrapperと、titleを示す静的でアクセシブルなfallbackだけを出し、iframeやscriptを出しません。公開ホストとStudio previewが`initializeSitePresentation`を起動し、`prefers-reduced-motion: reduce`でない間だけruntimeが `https://lottie.host/embed/` のcanonical URLからiframeを生成します。iframeは `sandbox="allow-scripts"`（origin保持なし）、`referrerPolicy="no-referrer"`、`loading="lazy"`、descriptor由来のtitle、`tabindex="-1"`、`aria-hidden="true"`、pointer操作なしに固定し、allow/fullscreenは付けません。media queryがreduceへ変わるとiframeを除き、戻ると再生成します。cleanupは生成iframeとlistenerをすべて除きます。編集canvasはruntimeを非操作で初期化するため外部playerを読み込まず、静的fallbackのままです。壊れたdata属性をruntimeで再検証して読み込まず、playerが表示できない場合もSSR fallbackはDOMに残ります。

FacebookのSSRはcanonical投稿URLへの実リンク、静的status、非表示の明示読込buttonだけを出し、plugin iframeやscriptを出しません。編集canvasは同じ静的表示のままです。Studioのinteractive previewまたは公開ホストで`initializeSitePresentation`を起動するとbuttonを表示し、利用者が「Facebook の投稿を表示」を押したときだけ、runtimeがcanonical URLを再検証して `https://www.facebook.com/plugins/post.php?href={canonical投稿URL}` のiframeを1つ生成します。iframeは `sandbox="allow-scripts allow-same-origin"`、`referrerPolicy="no-referrer"`、`loading="lazy"`、descriptor由来のtitleに固定し、allow/fullscreenは付けません。`interactive: false`ではbuttonを表示せず、通信もしません。cleanupはbutton listenerと生成iframeを除きます。投稿リンクは常に残るため、pluginがブラウザに拒否された場合や投稿が非公開・削除済みの場合もfallbackとして利用できます。sandboxはplugin自身のscriptとFacebook origin保持だけを許し、top navigation、popup、download、form、位置情報・カメラ・マイク等の権限は付与しません。plugin内のログイン・共有・外部遷移などが動くことは保証しません。

X / InstagramのSSRもcanonical投稿URLへの実リンク、静的status、非表示の明示読込buttonだけを出し、script、iframe、`srcdoc`を出しません。Studioのinteractive previewまたは公開ホストでruntimeを起動し、利用者が表示buttonを押した後だけcanonical URLと投稿リンクの一致を再検証します。Xはtrusted host codeが`initializeSitePresentation`または`PageEditor`へ任意の`xPostFrameUrl`として渡す、親documentとは別originの固定HTTPS HTML endpointだけを使います。この値はpage JSON・data属性・documentから受け取らず、資格情報・query・fragmentを含むURL、非HTTPS、親documentと同一originをruntimeが拒否します。未指定・不正ならXのbuttonを表示しません。明示操作後、endpointの固定pathを変えず、canonical X投稿URLだけをURL encodeした単一の`url` query parameterとして付けた`src`を生成します。X iframeは`sandbox="allow-scripts allow-same-origin"`、`referrerPolicy="no-referrer"`、`loading="lazy"`、descriptor由来のtitleに固定し、`srcdoc`、allow/fullscreenを持ちません。scriptsとorigin保持を併用するため、endpointの別origin配置は必須です。

Instagramは従来どおり固定`instagram-media` blockquoteと`https://www.instagram.com/embed.js`を`sandbox="allow-scripts"`のopaque iframeの`srcdoc`へ設定し、`src`、origin保持、allow/fullscreenを持ちません。X / Instagramともcleanupはbutton listenerと生成iframeを除き、カード外の投稿リンクを常に残します。投稿が非公開・削除済み、埋め込み拒否、第三者scriptの変更、privacy blocker、CSPによる拒否では投稿リンクをfallbackに使います。埋め込み内のログイン・共有・popup・download・form・top navigation・外部遷移は保証しません。

公開ホストの親CSPは、Xでは固定`xPostFrameUrl`のorigin/pathだけを`frame-src`へ追加し、`platform.twitter.com`のscript/frame許可は追加しません。X endpoint自身のCSPが公式widgetに必要な通信先を所有します。Instagramでは親CSPに`script-src https://www.instagram.com/embed.js`と`frame-src https://www.instagram.com`を明示します。Studio Workerのeditor routeは既存のmedia frame pathを許可済みですが、`PageEditor`へ固定`xPostFrameUrl`を渡します。不要になった`platform.twitter.com`の親`script-src` / `frame-src`は許可せず、Instagramと他providerは維持します。Dashboardや他routeのCSPは広げません。編集モードではX endpointをruntimeへ渡さず、X buttonを表示せず外部通信しません。previewはtrusted optionがある場合だけXを有効化できます。

このLottie実装が扱う編集項目はAsset link、アクセシブルなtitle、通常のbox/layout styleだけです。motion許可時にlottie.host hosted iframeの既定playerを表示しますが、STUDIOの6種類のplayback modeやtrigger・速度・方向を文書設定として提供しません。hosted iframeの閉じたURL契約から制御できない設定を推測して追加しません。

このpage node側の埋め込みと、`SitePresentationExternalFrame` は別の信頼境界です。固定providerは従来のURL形・固定iframe属性だけ、Blankは明示された`blankEmbeds`だけ、外部URLは上記の固定されたsandbox分岐だけを使い、presentation policyを受けません。presentation external frameはhost view内の空divを実行側descriptorで置換し、接続先host/pathとorigin保持の要否をtrustedな `externalFramePolicy` が決めます。page JSONからpresentation policyやsandbox権限へ昇格することはできません。

### フォーム

`form` / `label` / `input` / `textarea` / `select` / `option` / `button` / `fieldset` / `legend` を通常の `element` として扱います。フォームの `name`、ラベルの `htmlFor`、入力項目の `type` / `name` / `placeholder` / `required` / `value` / `checked` / `disabled` / `autocomplete` / `accept`、textarea の `rows` 等、タグごとの閉じた属性だけを許可します。input type は `text` / `email` / `tel` / `radio` / `checkbox` / `file` / `submit` / `search` / `password`、button type は `button` / `submit` に限定します。`accept` は MIME type または拡張子の最大16件です。`action` / `method` / イベント属性は JSON から受け付けません。限定 `data-*` は全element共通の規則に従います。

フォームの入れ子、通常の入力項目をform外へ置く形、子を持つ input、select 外の option、fieldset の先頭以外の legend、空の option を拒否します。例外として、送信しない表示操作の `button[type=button]` と、`name` を持たない `input[type=checkbox|radio]` をform外へ置けます。後者に対応する `label[htmlFor]` も同じform内外のscopeに置きます。submit 以外の input・textarea・select は `aria-label` / `title`、同じscopeで `label.htmlFor` が参照する一意な HTML ID、または文言を持つ `label` の内側への配置を必要とします。内包する入力は1つまでで、label の入れ子は拒否します。参照先のない label も拒否します。password と file の `value` は保存できません。radio / checkbox の初期値と checked は公開設定であり、利用者が入力した現在値ではありません。Studioの公開フォーム抽出・送信可否検査は `form` の子孫だけを対象にし、form外の表示操作を項目数・name・送信schemaへ含めません。

form は任意の `formCompletionPageId` を持てます。値は他の ID と同じく英字で始まる英数字・`_`・`-` の最大80文字だけで、form 以外では拒否します。これは URL、HTML属性、action、method、イベントhandlerではなく、trusted host が送信成功後に候補ページへ照合する不透明なページ ID です。renderer は DOM 属性へ出力しません。通常の文書データなので parse/save/undo/redo/複製で保持します。

`PageRenderer` / SSR は label、required、option 等をそのまま意味のあるHTMLとして出力します。一方、このリリースは問い合わせ送信、ファイル保存、完了画面、スパム対策、認証・認可を実装しません。`formCompletionPageId` があっても文書から送信先を指定できず、renderer は form を trusted な `method="dialog"` で出力します。dialog外のformではこのmethodの送信処理が中止されるため、静的HTMLでも既定では現在URLにも外部URLにも入力値を送りません。ホストは検証済み文書を描画した外側で、認証・CSRF・サーバー側再検証を含む独自の送信bindingを実装してください。静的HTML中の `method="dialog"` は保存文書へ逆輸入せず、ホスト接続後も action URL や実行コードをページJSONへ追加しません。

Studio 内サイトでは Studio がこのホストで、送信内容を保存せずに通知先へメールで送ります（[studio-managed-sites.md](studio-managed-sites.md) の「フォーム」）。trusted public host は送信成功後に `resolveFormCompletionPath(document, formNodeId, currentCandidates)` を呼べます。検証済み文書と、その時点でホストが取得した候補を渡すと、同じ site/locale、通常ページ、public、published、安全な root-relative 非template path、現在ページ以外という条件を毎回再検証し、現在の path または `null` を返します。削除、別サイト・別言語化、非公開化、未公開化、template化、不正path、重複ID、保存IDの不一致では `null` です。この関数は送信、通信、遷移を行いません。ホストが成功判定、利用者入力の保持、失敗表示、永続化、CSRF、実際の navigation を所有します。

複数候補の srcset、許可リスト外の SVG、任意 iframe tag/HTML、script、style、イベント属性は v1 の対象外です。

`p` や見出しなどの phrasing content の中への block element、入れ子のリンク、void element の子、不正な list / picture / form / table / SVG の子を拒否し、初期 HTML をブラウザが組み替えて hydration と食い違うことを防ぎます。ブロックは `<div data-nw-node="…" data-nw-block="…">` に包むため、flow content の中だけで利用できます。ブロック自身が返す HTML の妥当性は利用側で保証します。

## トークンと style

style のプロパティ名は mdn-data 2.27.1 と css-tree 3.2.1 から生成した標準プロパティの camelCase 名です。`all`、`content`、animation shorthand、`transition` shorthand、`--*`、ベンダー接頭辞は受け付けません。`transitionProperty` は状態遷移の対象を限定する値として受け付けます。`backdropFilter` は出力時に `-webkit-backdrop-filter` も自動で付けます。NIHO 固有の `skew` / `clipShape` / `backgroundFilter` / `appear` は従来どおりです。CSS の `transform` / `clipPath` / `filter` は別の標準プロパティとして使えますが、同じ段の `transform` と `skew`、`clipPath` と `clipShape` は併用できません。

tokens は最大 128 件です。名前は小文字英字から始まる英数字・`-` とし、`color` / `length` / `fontFamily` / `number` / `value` の型を持ちます。`length` は `clamp()` / `min()` / `max()` / `calc()`、`color` は `rgb()` / `hsl()` / `oklch()` / `color-mix()` 等の標準色、`fontFamily` は引用符付き family、`value` は URL を含まない任意の CSS 値を持てます。`{ token: "ink" }` と値中の `var(--ink)` は定義済み token だけを参照でき、出力では `var(--nw-ink)` になります。`var()` の fallback は受け付けません。

値は二段で検査します。`parsePageDocument` は 1,024 文字、括弧、数値上限を確認し、`;` `{` `}` `!` `\\` `<`、引用符の外の `/*` と `*/`、制御文字、URL token、`url` / `src` / `image` / `image-set` / `-webkit-image-set` / `element` / `paint` / `attr` を拒否します。Studio の全保存境界、公開準備、CLI の `check` / `push` はさらに css-tree lexer でプロパティ固有の文法を検査します。px は絶対値 10,000、相対長・割合は 1,000、時間は 3,600s までです。`1e5px` のような指数表記にも同じ上限を当てます。

背景画像は従来の `{ asset: { provider, id } }` と `"none"` に加え、素材参照または gradient 文字列の配列を持てます。文字列は linear / radial / conic gradient（repeating を含む）だけです。`backgroundSize` / `backgroundPosition` / `backgroundRepeat` はカンマ区切りの複数レイヤー値を使えます。素材だけを URL / image-set に解決し、gradient とレイヤー順を公開・キャンバスで共通に保ちます。

同じ段に shorthand と longhand がある場合、仕様データの対応から shorthand を先、longhand を後に出します。この順は公開 CSS とキャンバスの CSS 変数方式で共通です。

`borderRadius`、`aspectRatio`、`objectPosition` を含む標準プロパティは css-tree の標準文法に従います。`clipShape` だけは形の名前を保存し、trusted code の閉じた一覧（`none`、`house`）から `clip-path` を生成します。任意の SVG・path・URL は受け付けません。

node の `style` は `base` と `responsive` の宣言を持ちます。base を先に、続いて minWidth 昇順の `@media` を生成します。Grid はトラック列と限定した `repeat()` / `minmax()` に対応します。生の selector や CSS ファイルを JSON から読み込みません。CSS と token 変数は文書の根（`data-nw-scope` と、その短い別名の `data-nw-key` を持つ要素）の下だけに出力します。公開出力は、ノードに文書の別名と出現順から作る class（`<別名>-<番号>`）を付け、`[data-nw-key="…"] .<class>.<class>` で選びます。class が文書ごとに異なるため、入れ子の別文書へ同じノード ID のルールが漏れません。ブラウザは規則を class で振り分けるので、各ノードは自分の規則だけを照合します。編集画面のキャンバスは、ノードの `data-nw-owner`（同じ短い別名）と `data-nw-node` の属性で選びます。どちらも詳細度は属性3つと同じ（0,3,0）です。公開出力は、ノードの規則を段（基本 → 幅の昇順）ごとにまとめ、`@media` は幅ごとに1つにし、同じ段の中で宣言が同じ規則の selector を束ねます（疑似クラス・疑似要素を含む selector は束ねません。ブラウザが知らない疑似要素が並びにあると、規則全体が捨てられるためです）。同じ要素に当たる規則の前後（基本 → 幅別）と、文字スタイルより後に出ることは変わりません。キャンバスはノードごとの順のままです。ノードへ任意 class / style を付ける入口は設けず、data属性は上記の限定契約だけを許します。

## 文字スタイル

`textStyles` は名前付きの文字の見た目（STUDIO のテキストスタイル相当）で、最大 64 件です。名前は token と同じ規則です。各スタイルは任意の `label`、必須の `base`、任意の `responsive` を持ちます。使えるプロパティは `fontFamily` / `fontSize` / `fontWeight` / `lineHeight` / `letterSpacing` / `fontVariantEastAsian` / `fontStyle` / `textDecorationLine` だけです。色は含めず、カラーの token で共通化します。値・token 参照の型と解決値の検証、`responsive` の規則（320〜3840px、昇順、重複なし、最大 12 個）は node style と同じです。

```json
{
  "textStyles": {
    "heading": { "label": "見出し", "base": { "fontSize": 28, "fontWeight": 700 }, "responsive": [{ "minWidth": 768, "declarations": { "fontSize": 40 } }] }
  },
  "body": [{ "type": "element", "id": "title", "tag": "h1", "style": { "textStyle": "heading", "base": { "color": { "token": "ink" } } }, "children": [] }]
}
```

element と component の `style.textStyle` には存在する textStyles のキーだけを指定できます。CSS は token 変数 → box-sizing → 文字スタイル → ノード個別の順に出力します。文字スタイルは使われているものだけ、利用ノードの selector をカンマで束ねて base → `@media` 昇順で出力し、未使用のスタイルは出力しません。selector はノード規則と同じ形（公開出力は `[data-nw-key] .<class>.<class>`、キャンバスは `[data-nw-key] [data-nw-owner][data-nw-node]`）で詳細度が等しいため、後に出るノード個別の指定が全幅で文字スタイルより優先します。HTML の出力（data 属性）は変わりません。

## 構造化 keyframes と animation longhand

ページは任意の `keyframes` を `Record<名前, { frames: { at: number[], declarations: StyleDeclarations }[] }>` として持てます。名前は token と同じ規則で、ページ内は最大64定義、1定義は最大64 frame、1 frame は最大16 offset・64宣言、全定義の宣言は合計512までです。`at` は有限な0〜100で、同じ frame 内の重複を拒否します。宣言は通常の style と同じ閉じたプロパティ・値・token検査を使い、animation の入れ子と背景画像（`backgroundImage`。keyframes の素材は公開の素材一覧に集めないため）は拒否します。サイト共通とページを合成するときは同名のページ定義が丸ごと優先します。

ノードの `base` / `responsive` / `states` では `animationName`、`animationDuration`、`animationTimingFunction`、`animationDelay`、`animationIterationCount`、`animationDirection`、`animationFillMode`、`animationTimeline`、`animationRange` だけを animation longhand として保存できます。animation shorthand、任意のCSS、未定義の `animationName` は拒否します。値は最大8件のカンマ区切りで、時間は絶対値60秒以内、反復回数は1000以内（または `infinite`）、timeline は `auto` / `none` / `view()`、range は標準の閉じた scroll range 名と0〜100%だけです。

公開名は論理名をそのまま出さず `nw-<文書scope>-<名前>` に書き換えます。ノードの animation 宣言と使用中の keyframes だけを `@media (prefers-reduced-motion:no-preference)` 内へ出し、`animationTimeline` が `auto` / `none` 以外のノードはさらに `@supports (animation-timeline: view())` 内へ入れます。編集キャンバスの motion が paused のときは宣言・keyframesを出さず、scope全体へ `animation:none!important; transition:none!important` を適用します。既存の `appear` は固定効果・固定名のまま同じ reduced-motion 規則に従います。

## 演出（状態・変形・遷移・登場・幅別の表示）

公開 HTML は JS なしで内容と操作がすべて見える・使える状態で返し、初期表示で内容を隠しません。動きはすべて `@media (prefers-reduced-motion:no-preference)` の中だけ、hover は `@media (hover:hover)` の中だけに出力します。

| 項目 | 文書 | 値 |
| --- | --- | --- |
| 変形 | `translate` / `rotate` / `scale` / `skew` / `transformOrigin`（base・responsive） | 移動は長さ 1〜2 個（px は ±1000、rem/em は ±64、% と vw/vh は ±100。数値は px）、回転は ±360deg（数値は deg）、拡大・縮小は 0〜5 の数 1〜2 個、傾きは ±180deg（数値は deg、2 軸は空白区切り）、原点は `left top` … `right bottom` と `center` の 9 値 |
| 遷移 | `transitionProperty`（任意）/ `transitionDuration` / `transitionDelay` / `transitionTimingFunction` | CSS property 名のカンマ区切り（`all` / `none` は単独指定）。時間と easing も最大64件のカンマ区切りにでき、各時間は0〜5s（`ms` 可、数値は ms）、easing は `ease` `ease-in` `ease-out` `ease-in-out` `linear` 等 |
| 状態 | `style.states.hover` / `focus` / `focusWithin` / `active` / `checked` / `open` / `disabled` | 通常の style と同じ標準 CSS プロパティと NIHO 固有プロパティ。ただし背景画像と背景画像フィルターは要素全体に掛かってしまうため受け付けません（擬似要素の層の `states` では使えます）。`checked` は input、`open` は details、`disabled` は対応するフォーム部品だけ |
| 登場 | `style.appear` | `effect`（`fade` `fade-up` `fade-down` `fade-left` `fade-right` `zoom`）、`trigger`（`load` / `view`）、`duration` 100〜3000ms、`delay` 0〜3000ms、任意の `easing`。同じノードの base / responsive / states / 擬似要素の無い when に `animationName` があると、登場の `animation` が上書きするため併用できません |
| 幅別の非表示 | `style.hidden` | `{ minWidth, maxWidth? }` の配列。minWidth は 0 か 320〜3840、maxWidth はその範囲の最後の幅（含む）で minWidth より大きい整数。昇順・重なりなし・最大 12 |
| 横スクロール | `overflowX` / `scrollSnapType` / `scrollSnapAlign` | `visible` `hidden` `auto` `scroll` / `none` `x mandatory` `x proximity` / `none` `start` `center` `end` |

CSS はノード規則の後に、状態 → 条件付きの見た目 → 遷移 → 登場 → 幅別の非表示の順で出力します。hover は `@media (hover:hover){<sel>:hover{…}}`、focus はキーボード操作で必ず見える `<sel>:focus-visible{…}`、focusWithin は `<sel>:focus-within{…}`、checked / disabled は同名の疑似クラス、open は `[open]` です。NIHO 固有の `skew` は制限済み角度から `transform:skew(...)` を生成し、標準の `transform` は css-tree が認める URL を含まない値をそのまま出力します。状態スタイルで使う遷移対象は、`transitionProperty` があればその指定を使い、なければ対応済みプロパティから生成します。状態スタイルの無いノードの遷移の指定は出力しません。

`when.media: "print"` は `@media print` 内に、`when.media: "selection"` は `::selection` に出力します。

## 擬似要素の飾りと条件付きの見た目

基本・幅別の `backgroundFilter` は背景専用の `::before` を使うため、同じノードの `pseudo.before` との併用を拒否します。`pseudo.after` は併用できます。

`NodeStyle.pseudo` は `before` / `after` のレイヤーを持ち、各レイヤーは必須の `content`（0〜200文字の通常文字）と任意の `base` / `responsive` / `states` を持ちます。renderer は子要素を作らず、本来の `::before` / `::after` として出力します。そのため `ul` の直下、`details` の先頭 summary、`picture` の source/img、flex/grid の子数と `:first-child` は変わりません。void要素には指定できません。`content` は装飾であり翻訳単位に含めず、`url()`・`attr()`・counter・HTMLは保存しません。意味のある文言は通常のノードに置きます。

`NodeStyle.when` は最大16件です。通常の条件は、同じ文書内の一意なノードID `node` と、`state` または `attr: { name: "data-*", equals? }` のどちらか一方、任意の `pseudo`、安全な `declarations` を持ちます。`state` は通常の状態と同じ閉じた値です。`attr.name` は小文字英数字と `-` の data 属性名だけで、script は属性を付け外しするだけにします。参照先が消えた文書は拒否します。ノードの削除は、そのノードを指す when を同じ操作で外します（取り消せば一緒に戻ります）。`pseudo` を指定する場合は自分の同名レイヤーが必要です。

条件付きの見た目には、`{ media: "print", pseudo?, declarations }` と `{ media: "selection", declarations }` も指定できます。前者は印刷時、後者は文字選択中に適用します。`selection` は `color` と `backgroundColor` だけを受け付けます。これらはノード参照を持たないため、IDの付け替えでは変更しません。Studio GUI では条件一覧から宣言を編集できます。

ID を付け替える処理では `node` も同じ対応で付け替えます。共通の枠は枠の ID と同じ接頭辞を付け、部品の展開・切り離しは部品の定義の when だけを部品の中の新しい ID へ付け替えます（インスタンスの `style.when` はインスタンスを置いた文書のノードを指したままです）。一覧（`itemList`）のテンプレートの中のノードは同じテンプレートの中の when からだけ指せ、公開時は行ごとの複製の ID へ付け替えます（空欄で省いた要素を指す条件は外します）。一覧の外からテンプレートの中を指す文書は拒否します。通常のリストを一覧へ変換するときは、各行の中を指す when を1行目の同じ位置の要素へそろえ、別の行を指す when があれば変換を止めます。単独のカードの変換ではカード自身を指す when を新しいカードの ID へ付け替えます。複製と貼り付けは断片の中を指す when を新しい ID へ付け替え、断片の外を指す when は同じ文書で参照先が残っているときだけ残し、それ以外は外します。

公開 CSS は条件ノードと対象ノードの最も近い共通祖先を一意なノードclassで選び、`<祖先>:has(<条件ノード>:checked) <対象ノード>` の形にします。条件または対象が共通祖先自身なら不要な子孫 selector を足しません。自分自身の data 条件は `<自分>[data-x="v"]` として出します。具体的なノードclassを使うため、同じ祖先に似た組が並んでも別の対象へ波及しません。キャンバスは同じ構造を `data-nw-owner` / `data-nw-node` で出します。

Studio のインスペクターは既存レイヤーを「飾り（前）」「飾り（後）」として一覧し、通常の色・大きさ・位置・状態パネルで宣言を編集します。when は条件を読み取り専用で表示し、宣言の編集と条件全体の削除だけを提供します。文字選択の条件は色と背景色だけを編集できます。条件の新設と装飾文字の決定は文書JSONを編集するAIが行います。

登場の keyframes は文書 scope 付きの固定名（`<scope>-fade-up` 等）で、使われた効果だけを出力します。内容は動き始めの opacity と translate / scale だけで、レイアウトはずれません。`load` は `animation:<name> <duration>ms <easing> <delay>ms both`、`view` はさらに `@supports (animation-timeline: view())` の中で `animation-timeline:view(); animation-range:entry 0% entry 60%`（時間は auto、遅れは使わない）です。動きを減らす設定の利用者と未対応のブラウザでは animation 自体を適用しないため、内容はそのまま見えます。

幅別の非表示は全ノード規則の最後に `@media (min-width:Apx) and (max-width:B.98px){<sel>{display:none}}`（minWidth 0 は min を省く、maxWidth が無ければ max を省く）として出力し、表示用の display を戻す規則は持ちません。業務ブロックの表示領域（`slots`）の style では `states` / `appear` / `hidden` / `textStyle` を受け付けません。共通部品のインスタンスの style では同じキーを使え、root の指定に重ねます（状態はプロパティ単位、登場と非表示は丸ごと置き換え）。

## CMS の本文の要素（`style.richText`）

CMS の本文（`target: "rich-text"` の結び付け）を入れる要素は、本文の要素の種類ごとの見た目を `style.richText` に持てます。持てるのは `div` / `section` / `article` の要素だけで、それ以外の要素・業務ブロック・インスタンスでは拒否します。

```json
{ "type": "element", "id": "article-body", "tag": "div", "style": { "richText": {
  "p": { "base": { "fontSize": "1rem", "lineHeight": 2 }, "responsive": [{ "minWidth": 481, "declarations": { "marginTop": 20 } }] },
  "h2": { "base": { "backgroundColor": "#ecf9da", "borderLeftWidth": 5, "borderLeftStyle": "solid", "borderLeftColor": { "token": "accent" } } }
} }, "children": [] }
```

- 種類は `p` `h2` `h3` `h4` `ul` `ol` `li` `a` `strong` `blockquote` `figure` `figcaption` `img` `nav`（目次）です。各種類は通常の style と同じ `base` / `responsive` の形で、値の文法と token 検査を共通にします。プロパティの許可リストは標準 CSS 全体へ広げる前の一覧を保ちます。`states` / `appear` / `hidden` / `textStyle` と animation longhand は受け付けません。背景画像（`backgroundImage`、素材の参照になる）と背景画像フィルター（`backgroundFilter`、本文の要素では文字や画像にも掛かってしまう）も受け付けません。
- `responsive` の幅は、エディタの段・段の使用数・未使用の段の検出に含めます。本文の要素だけが使う幅は、正規化で隣の段へ自動でまとめません。
- CSS は要素の規則の直後に、`<要素の selector>>:where(p){…}` の形で出します。`p` `h2`〜`h4` `ul` `ol` `blockquote` `figure` `nav` は直下、`li` は直下のリストの項目（`>:where(ul,ol)>:where(li)`、目次の一覧は含めない）、`a` `strong` `img` `figcaption` は中のすべてです。
- `:where` で詳細度を足さないため、本文の要素自身の指定（CMS の本文の style 属性から作る要素の style）が同じ詳細度で後に出て勝ちます。公開ページの reset と本文の既定の組み方には勝ちます。
- 編集キャンバスでは値を CSS 変数（`--nw-Node-<ID>-rich-<種類>-base-<プロパティ>`）で渡します。共通カラーの使用数・削除の確認・版の差分にも含めます。

scope はページ間の CSS selector の衝突を避けるもので、Shadow DOM のような完全な隔離ではありません。ホストサイトの global CSS、継承、登録ブロックの CSS は描画に影響します。外側のサイトで必要な reset と視覚確認を行ってください。同じ文書の重複表示は同じ style が複数出ることがあります。

## 動的ブロック

`BlockRegistry` の各エントリは `props` 契約と React `component` を持ちます。JSON に実装コード、ファイル名、import path、実行式を保存しません。登録されていても props の許可リスト外の値は渡しません。props の名前は信頼できる registry 側で定義し、React の特殊 props や `on…` は拒否します。

`string` の上限は最大 4,096 文字、`url` は安全な公開 URL、`number` は有限数と任意の min/max、`boolean` は真偽値、`enum` は指定値の文字列です。必須かどうかは `required` で明示します。文字列 prop を URL に使う設計は避け、URL prop を宣言します。props に文書からオブジェクトや配列は渡せません。複雑なデータは公開 ID を渡してアプリの adapter へ接続します。

renderer は同期の React ツリーを返します。データ取得は呼び出し前に利用側で完了させ、データを閉じ込めた同期 component を registry に置く構成を推奨します。Astro の静的 HTML helper は hydration 情報を含みません。Next.js の Client Component や Astro island を利用する場合は利用側がフレームワークの規約に合わせて wrapper を定義します。未知ブロックを静かに空欄にする fallback はありません。

## エラーとリソース上限

無効入力は `DocumentValidationError` で止め、`path` に原因の位置を返します。実際の入力値はエラー文へ埋め込みません。描画 API と CSS API は毎回検証し、無効文書の途中までを公開しません。登録コンポーネント自身が投げる例外は呼び出し側へ伝わります。ページ配信時のエラーページ・直前の公開 revision の利用はアプリ側で決めます。

上限は 5,000 ノード、深さ 48 段、単一 text 100,000 文字、本文 text 合計 1,000,000 文字、属性 2,048 文字、通常URL 2,048 文字、Map embed URL 16,384文字（`pb`は16,000文字）、CSS 値 1,024 文字、レスポンシブ指定 12 個、幅別の非表示 12 個、token 128 件、文字スタイル 64 件です。これらはパース済みオブジェクトの上限です。HTTP リクエスト・ファイルのバイト上限と JSON parse は受け取り側で管理します。

## 検証範囲

対象限定テストで文書契約、入力拒否、文書のコピー、scoped CSS、許可されたレイアウト、文字スタイルの CSS の順序と束ね方、過大値の上限、演出の値の境界と CSS の出力位置（hover・focus-visible・reduced-motion・`@supports`・非表示が最後）、開閉の入れ子、旧文書の出力が変わらないこと、registry の props 検証、登録ブロックが初期 HTML に含まれること、React `renderToString` と共通 HTML helper の一致を確認します。

実際の Next.js / Astro アプリでの bundling・hydration・CSP・サイト全体 CSS の視覚確認は利用側の導入時に行います。nonce を必須とする CSP を使うサイトでは、現在のインライン style の配信方法を導入前に調整する必要があります。

## サイト共通スタイル

保存契約・エディター・多言語と公開 snapshot・ホストの実装手順を含む全体の正は [サイト共通スタイルの契約](site-styles-contract.md) です。この節は文書と描画側の規則です。

ページ JSON の `schemaVersion` と必須フィールドは変更しません。描画用の `SiteSettings` に任意の `tokens` / `textStyles` / `keyframes` を含められますが、ホストは版付き `site.styles.*` のdraft/published状態として管理し、ページにはページ所有の定義だけを保持します。ページにstyle版は保存しません。設定を渡さない既存ホストの検証・描画は従来どおりです。

```ts
const settings = parseSiteSettings(siteSettingsJson);
const page = parsePageDocument(pageJson, blocks, { siteStyles: settings });
// page.tokens / page.textStyles は入力に含まれていたページ定義だけ。
const effective = resolvePageStyles(page, settings);
// 部品があるページは展開時にも同じ設定を渡す。
const resolved = resolvePageDocument(pageJson, library, blocks, settings);
```

優先順位は、token と文字スタイルそれぞれについて `site → page` です。同名の定義はページが丸ごと上書きします。文字スタイルのプロパティ単位の合成はしません。共有定義と同じ値でも、明示されたページの override は保持し、将来のサイト変更から独立させます。

サイトの文字スタイルはサイトの token だけで検証し、ページによる未定義参照の補完を許しません。その後、実効 token で継承した文字スタイルを再検証します。ページの override によって token の種類が不適合になった場合も拒否します。未解決の token / textStyle、型不一致、未知フィールド、上限超過を許しません。共有値を参照するページは、設定を省略して検証すると拒否されます。

`PageRenderer` の `siteStyles`、`renderPageToHtml(document, blocks, { siteStyles })`、`generatePageCss(document, blocks, assets, siteStyles)` は同じ解決関数を使います。`resolvePageDocument` の返す展開済み文書には実効定義が含まれるため、そのまま設定なしで描画できます。この展開済み文書をページ下書きや公開snapshotの正本へ保存しないでください。

公開描画は現在のpublished style snapshotを全ページで共有します。`site.styles.publish`（Studio-native ではサイトの公開）はサイトのpublished pointerを一度に切り替えるため、ページごとのstyle版固定は不要です。
