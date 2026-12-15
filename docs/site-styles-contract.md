# サイト共通スタイル契約

サイト全体で共有する token・文字スタイル・構造化 keyframes を、保存・描画・編集で同じ規則にする契約です。ページ JSON の schema と、既存ページの見た目は変更しません。

## 状態と描画

サイト共通スタイルには `draft` と `published` の2状態だけがあります。

```ts
type SiteStylesSnapshot = {
  draft: { version: string; styles: SiteStyles };
  published: { version: string; styles: SiteStyles };
};
```

ページは style version を保持しません。編集・検証はサイトの現在の `draft.styles`、HTMLを新しく生成するときは現在の `published.styles` を使います。Studio-native managed siteでは、既存HTMLを再生成する接続は#527で追加します。ページごとの `stylesVersion`、site publication epoch、migration/publication fenceは使いません。

実効値は token・文字スタイル・keyframes ごとに `site → page` の順で重ね、同名はページ定義が丸ごと優先します。サイトの文字スタイルとkeyframesはサイトのtokenだけで検証します。`PageRenderer`、`renderPageToHtml`、`generatePageCss`、`resolvePageDocument` は同じ解決規則を使います。生成されるHTMLは、その生成時点のpublished style snapshotを反映します。

## 共通操作

GUIのスタイルパネルと `niho-edit styles` は、どちらも次の `site.styles.*` APIを使います。

| 操作 | 入力 | 結果 |
| --- | --- | --- |
| `site.styles.read` | site ID | `{ draft, published }` |
| `site.styles.edit` | `{ expectedVersion, edits }` | `saved`、`referenced`、422検証失敗、または409競合 |
| `site.styles.publish` | `{ expectedDraftVersion, expectedPublishedVersion }` | `{ status: "published", version, styles }` または409競合。Studio-native は提供しない |

`edits` は1回のCASで適用する配列です。

```ts
type SiteStylesEdit =
  | { type: "set"; styleKind: "token" | "textStyle"; name: string; value: DesignToken | TextStyle }
  | { type: "keyframes"; value: Record<string, KeyframeDefinition> }
  | { type: "delete"; styleKind: "token" | "textStyle" | "keyframes"; name: string }
  | { type: "rename"; styleKind: "token" | "textStyle" | "keyframes"; from: string; to: string };
```

ホストはedit全体を一つのstorage transactionで処理します。Studio-native managed siteでは、draftまたは公開中のページが参照するtoken・文字スタイルのrename/deleteを拒否し、参照するページのusageを返します。tokenの参照は `{ token }` と値の中の `var(--name)` の両方を数えます。token renameでは、サイトのtoken値・文字スタイル・keyframes内のtoken参照（`var(--name)` を含む）を同じedit内で更新します。keyframes renameでは、現在のページ下書き、共通の枠、部品ライブラリの `animationName` と定義を同じtransactionで更新します。ページに改名前と同名のkeyframes定義があれば、その参照はページoverrideなので更新しません。改名先にページoverrideがあり意味が変わる場合はusageを返して拒否します。rename先の衝突、型不一致、未解決参照は書込み前に拒否します。

token・文字スタイル・keyframesをdeleteするとき、ホストはページ、共通の枠、部品、関連する共通定義の全参照を列挙します。参照が1件でもあれば何も書かず、`{ status: "referenced", usages }` を返します。usageはkind、安定ID、任意のlocale/pathを持ち、GUIとCLIは利用箇所を表示します。未参照の定義だけ削除できます。値更新と追加も、変更後のdraft全体を信頼境界で再検証してから保存します。

`keyframes` の形・上限・animation longhand・scope付きCSS名・reduced-motion / timelineの出力規則は [文書契約](document-contract.md#構造化-keyframes-と-animation-longhand) と同じです。サイトとページは各64定義まで、合成後は最大128定義です。

CSS 値はページ文書と同じ二段検査を使います。`parseSiteStylesWithFrame` が URL・区切り文字・禁止関数・未定義 token・括弧・長さを軽量検査し、Studio Worker の `assertPersistableStyles` が tokens、textStyles、frame、componentLibrary を css-tree のプロパティ文法で再検査します。`site.styles.edit` の確定前とサイト公開の準備で必ず実行し、CLI の `check` / `push` も同じ関数を使います。値の型、`var(--token)` の書換え、背景レイヤー、shorthand 順は [文書契約](document-contract.md#トークンと-style) と同じです。

| 保存・公開経路 | 共通の検査境界 |
| --- | --- |
| ページの save / apply / restore | `persistDraft` → `storePageSource` |
| ページ・Project の作成、移行取込 | `storePageSource` |
| `site.styles.edit`（tokens / textStyles / keyframes / frame / componentLibrary） | `putManagedSiteStyles` |
| ページ・サイト・CMS の公開準備 | `prepareManagedPagePublicationBatch` |
| CLI `check` / `push` | `validateFiles` |

各共通境界が `assertPersistableStyles` を呼ぶことと、各入口がその境界へ集約されることを回帰テストで固定します。

publishはdraft版とpublished版をCASし、サイト単位のpublished pointerを一度に切り替えます。request時に描画するhostは次の描画から新しいsnapshotを使います。Studio-native managed site は `site.styles.publish` を提供せず、styles の draft をサイトの公開（`site.publish`）の共通変更 `site-styles` として出し、公開中の全ページの HTML を同じ公開で作り直します。ページだけを選んだ公開は公開中の styles を使います。ページ公開・rollback・release-setのrequestやplanにstyle版やepochを含めません。

## CLI

```sh
niho-edit --origin https://site.example --site sample styles read
niho-edit --origin https://site.example --site sample styles edit --json edits.json
niho-edit --studio --origin https://studio.example --site sample publish
```

CLI の `styles publish` は撤去しました（`styles_publish_removed`）。styles の draft は `publish`（サイトの公開）で出します。

`pull` / `push` は `site/styles.json` の `keyframes` をほかの共通値と同じく保持します。JSON差分に操作履歴が無くても、削除1件と追加1件の定義内容が一意に一致するときはkeyframes renameとして復元し、参照更新を原子的に実行します。曖昧な一致や定義変更を伴う場合は一括置換として扱います。

GUI用の `createEditingApiSiteSettingsFacade` はスタイル差分を同じ `site.styles.edit` へ変換します。別のGUI専用保存経路は作りません。409では入力を保持し、`referenced` では返された利用箇所を表示します。

GUIのスタイル一覧はサイト共通・ページ所有それぞれのkeyframes名、offset、所有元を読み取り表示します。定義の直接編集は置かず、ノードの9個のanimation longhandをインスペクタの「その他の指定」で編集します。GUI保存はページ操作 `{ type: "keyframes", value }`、サイト保存は上記の一括置換editを使います。

GUIでは表示ラベルと識別名を別に編集できます。識別名の変更は `rename` edit として送信します。ページ参照が残っている場合はusageを表示し、参照を解消してから変更します。下書きを保存した後、公開済み版との差があれば、`site.styles.publish` を提供するホストではスタイルパネルから公開できます。公開は `site.settings.write` と `pages.publish` の両方を要求し、draft・publishedの版を指定して一度でpointerを切り替えます。Studio-native ではスタイルパネルに公開ボタンを置かず、編集画面の右上の「公開」で出します。

スタイルパネルは STUDIO と同じく「サイト共通」を既定で開きます。サイトにまだ色・テキストスタイルが無く、ページだけの値があるあいだ（サイト共通へ寄せる前）は「このページ」を開きます。「このページ」の切替は、ページだけの値があるときだけ出し、ページだけの値が無くなるとサイト共通へ戻ります。

色の一覧と要素の色の候補は、最初に見える色を少なくします。開いているページで使っている不透明の色を多い順に上へ並べ、透明・透明度の段階・このページで使わない色は「その他の色（件数）」に畳みます（よく使う色が1つも無いページでは畳みません）。色の候補はサイト共通を先に並べます。テキストスタイルとほかの値は、ページの一覧で使われていないものを畳みます。

### ページの色をサイト共通へ寄せる

ページごとの文書に色があるサイトは、一度だけ次の順で移します。ページの色は例外として残せます（同じ名前で値が違うページだけの色など）。

1. 全ページ（各言語・テンプレート・共通の枠）の色を集め、値（色と透明度）ごとにまとめる。参照の無い色は移さない。
2. 値ごとにサイト共通の色を1つ作る（`site.styles.edit` の `set`）。名前の一覧は移す前に確認する。
3. 各ページで `pages.apply` の `tokenReplace`（[編集 API 契約](editing-api-contract.md)）を送り、参照をサイト共通の色へ付け替えてページの色を外す。
4. 全ページの公開 HTML の計算後の色が変わらないことを確かめる。CSS 変数名は変わるので、文字列ではなく計算後の値で比べる。
5. サイト共通スタイルと全ページをまとめて公開する。

## 正規化とlint

normalizationは既存文書を一度だけ整理する移行ツールとして残します。通常編集やpublishのたびには実行しません。計画・明示承認・版照合・undo/verifyの既存手順を使います。

lintは継続利用しますが、役割を保存データを変更しない軽量検査に限定します。未使用のページtoken、既存tokenと同値のリテラル、冗長な幅別上書き、名前のない大きなsection、未使用breakpointを報告します。参照整合性と型検証は保存時のparser/APIが担うため、lintをmigration fenceやpublish条件にはしません。

## ホスト実装条件

- `read` は同一snapshotからdraft/publishedを返す。
- `edit` はsite IDとdraft versionを照合し、参照列挙・rename書換え・定義変更を一つのtransactionで確定する。
- `publish` はdraft/published versionを照合し、site-wide published pointerを原子的に切り替える。
- 新たに描画・生成するページは現在のpublished stylesを共有し、過去の履歴snapshotを変更しない。既存Studio-native HTMLの再生成は#527で接続する。
- site/project scopeを各層で検証し、別サイトの参照を書き換えない。
- Studio-native managed siteのstyle snapshotはR2のimmutable object、版pointerとdigestはD1で保持する。版は、部分（`tokens`・`textStyles`・`keyframes`・`fonts`・言語ごとの `frame:<locale>`）ごとの内容の SHA-256 への参照の一覧で、部分は `sites/{siteId}/site-styles/parts/{sha256}.json` に1回だけ保存する。保存1回で履歴に足すのは、新しく書いた部分と一覧の大きさだけ。styles 全体を1つの object にした旧形式の版も読める。snapshotは1 MiBまで、参照中の履歴はmanaged CMSと同じ100 MiB上限に従う。

## 共通の枠（`frame`）

`SiteStyles.frame` は、言語ごとの共通のヘッダー・フッターとページ全体の包みです。`PageDocument.meta.withoutSiteFrame: true` のページは包みません。版・下書きと公開・`site-styles` の「未公開の変更」・`publish`（サイトの公開）・`site/styles.json` の同期は、tokens・textStyles と同じ仕組みです。

```ts
type SiteFrame = { [locale: string]: { header: PageNode[]; footer: PageNode[]; overlays?: { id: string; label: string; body: PageNode[]; triggerIds: string[]; closeIds: string[] }[]; tokens?; textStyles?; layout?: NodeStyle } };
```

- header・footer・overlay の `body` は、ページの節点と同じ検証を通ります（コンポーネント・インスタンスは使えません）。枠の tokens・textStyles は、サイトの tokens の上に重ねて検証します。節点の ID は60文字までです。
- `overlays` は最大8件です。`id` は枠内で重複できず、label は160文字までです。各 `triggerIds`・`closeIds` は1〜16個で、header・footer・overlay本文のどこかにある一意な HTML `id` を参照します。開く/閉じる属性は、そのIDを持つ要素に描画時に付けます。
- 公開時、CMS の結び付けを解決した後の本文を、`withoutSiteFrame` がないページでは `layout` を持つ `div` の中の `main` に入れ、前に header、後に footer を並べます。overlay は枠の最後に `role="dialog"` で置きます。枠の節点の ID には接頭辞（`nwframe-h-`・`nwframe-f-`・`nwframe-o-`）が付きます。overlay があるページだけ、公開 `initializeSitePresentation` runtime と overlay CSS を読み込みます。開閉、Esc、focus trap、閉じた後のフォーカス復帰は既存 runtime が扱います。tokens・textStyles は枠の分を足し、同名ならページを優先します。枠のあるページの公開 HTML には、移行元の SitePresentation と同じ reset（`neutral-v1`。見出し・段落・一覧・図の余白、一覧の記号、リンクの色と下線、画像の最大幅、閉じた `details` の中身）をページの scope に出します。その言語の枠が無ければ、HTML は変わりません。
- 編集は `site.styles.edit` の `{ type: "frame", locale, value }` で、その言語の枠を丸ごと置き換えます（`value: null` で外す）。枠全体の検証に失敗したときは422 `validation_failed` を返し、保存しません。`siteStylesEdits` は `frame` の差分も作ります。keyframesの改名は枠内の参照も更新し、使用中削除はlocale usageを返します。
- 言語切替は、枠（またはページ）に `attrs.hrefLang` を持つ `a` を置きます（例: 日本語の枠に `{ href: "/en", hrefLang: "en", lang: "en" }` で「English」、英語の枠に `hrefLang: "ja"` で「日本語」）。公開時、`href` は表示中のページに対応する、その言語の公開ページの path になります。対応するページが無いページでは、その `a` と、中身がその `a` だけの包み（`nav` 等）を出しません。見た目は通常の節点と同じ style で決めます。そのほかのサイト内リンクの言語の合わせ方は [studio-managed-sites.md](studio-managed-sites.md) の「公開配信」にあります。
- GUI のスタイル・サイト設定は `frame` を表示も変更もせず、保存しても消しません。枠は `niho-edit styles` か `site/styles.json` で直します。
- 保存できる大きさは、`frame` を含めて 1 MiB までです。

## Web フォント（`fonts`）

`SiteStyles.fonts` は、サイトが配信する Web フォントの `@font-face` 定義の配列です（最大512件）。各定義は family・woff/woff2 の URL（1〜4件）・style・weight・display・unicodeRange だけを持ち、`SitePresentation.fonts` と同じ規則で検証します。CSS 文字列は受け付けません。URL は中身が変わらない版付きの素材（ファイル名に hash を含むなど）を指します。

- 版・下書きと公開・`site/styles.json` の同期は tokens・textStyles・frame と同じ仕組みです。編集は `site.styles.edit` の `{ type: "fonts", value }` で、配列を丸ごと置き換えます（空配列で外す）。
- 公開時に、公開設定の `resourceOrigins` にある HTTPS の URL を持つ定義から、サイト共通の `@font-face` の CSS を1つ作ります。許可外の URL は入れません。CSS は中身の sha256 を名前に持つ公開物として保存し、公開 manifest の `fontStylesheet` にその sha256 を残します。ページは公開 prefix の下の版の無い `/_niho/fonts.css` を読み、公開 Worker は manifest が指す CSS を `Cache-Control: public, max-age=600, stale-while-revalidate=86400` と ETag で返します。CSS の中身やサブセットが変わっても、ページの HTML を作り直さずに済みます。前に公開した HTML が指す版付きの `/_niho/fonts-<sha256>.css` も `Cache-Control: public, max-age=31536000, immutable` で返します。ページの HTML には `@font-face` を書きません（`font-display: block` の定義を除く）。
- ページ（枠を含む）の tokens・文字スタイル・ノードの `fontFamily` が CSS の family を1つでも参照するページだけ、その CSS を `<link rel="stylesheet">` で読みます。`<link>` は本文の後（`</body>` の直前）に置き、最初の描画を止めません（`swap` の書体は届いた後に差し替わります）。`font-display: block` の定義（アイコンなど）は外部 CSS に入れず、そのページが使う分だけを `<head>` の `<style>` に書きます。外部 CSS が届く前に、代替書体で合字の名前などが見えないようにするためです。CSP は `style-src` に `'self'`、`font-src` にページが参照する family の定義の URL のディレクトリ（末尾 `/`）だけを許可します。参照しないページは CSS を読まず、`font-src 'none'` です。unicode-range で分割された書体は、ブラウザがページの文字に当たるファイルだけを取得します。
- GUI のスタイル・サイト設定は `fonts` を表示も変更もせず、保存しても消しません。`niho-edit styles` か `site/styles.json` で直します。

### サイトで使う字だけのサブセット（`subsetFrom`）

和文の書体は、分割版（unicode-range ごとの多数のファイル）のままだと、1ページで数十ファイルを読みます。サイトで使う字だけの1ファイルを作り、分割版の後ろに重ねます。

- `fonts` の面のうち `subsetFrom: { url, sha256 }` を持つものが、サブセットを作る面です。`url` は元の書体（TrueType・OpenType）の HTTPS の URL、`sha256` はその中身の hash です。この面は `sources` を空にし、`unicodeRange` を持ちません。weight・style・display は作ったサブセットの面に使います。family ごとに1つまでです。
- 作ったサブセット（WOFF2）は、公開 prefix の下の `/_niho/fonts/<sha256>.woff2` から `Cache-Control: public, max-age=31536000, immutable` で返します。公開 Worker は `/_niho/fonts.css` の後ろにサブセットの面（unicode-range はサブセットに入れた字だけ）を足します。ブラウザは同じ family の面を後ろから探すので、サブセットに入っている字はサブセットから、入っていない字（作り直す前に増えた字）は分割版から読みます。サブセットがまだ無いときや作れなかったときは、分割版だけで表示します。
- その family を使うページは、`font-src` に `'self'` を足し、書体 CSS を読みます（分割版の無い family でも読みます）。`subsetFrom` を足したり外したりした後は、`publish`（サイトの公開）で全ページの CSP を作り直します。
- 作り直し: 公開版が切り替わった後（`commitPublication` の `afterPublish`）、Studio は公開の応答を待たせずに、公開中の全ページの字の記録（`<HTML の sha256>.font-text-v1.json`）を合わせ、family ごとに前回求めた字に無い字があれば作り直します。いつも入れる字は ASCII、和文の約物・かな（U+3000–30FF）、全角の英数・記号（U+FF01–FF5E）です。元の書体・weight・style・display が変わったときも作り直します。足りない字が無ければ何もしません（サイト全体の復元でも同じ）。
  - 元の書体は、公開設定の `resourceOrigins` にある origin から読み（40MB を超えれば読みながら止める）、`sha256` が違えば作りません。WASM（harfbuzz の subset と woff2 の圧縮）で、元の書体に無い字を除いた WOFF2 にし、字の対応表が求めた字と一致するかを確かめます。名前表は著作権・名前・ライセンス（ID 0–6, 13, 14）を残し、組版の機能はすべて残します。
  - 同時の作り直しは1本です（D1 の lease、10分）。作り直している間に次の公開が成立したら、終わった後に公開版を読み直してやり直します。失敗したら前のサブセットのまま（無ければ分割版だけ）で、理由を `managed_font_subset_builds.last_error` に残します。同じ組（字・元の書体の URL と sha256・descriptor・許可 origin）では、どれかが変わるまで作り直しません。
  - `subsetFrom` の面を外すと、次の作り直しでサブセットの行を外し、分割版だけに戻ります。

#### 元の書体を置く手順と切り戻し

1. 元の書体（TrueType）と、そのライセンス文（OFL.txt）を、書体の公式の配布元から取得します。Google Fonts の書体は、公式リポジトリ（`google/fonts`）の `ofl/<書体>/` だけから取得します。
2. 各ファイルの sha256 を計算し、取得元の URL・sha256・OFL.txt を、サイトの運用記録（非公開）に残します。サイトの書体がその書体であることの根拠（移行元の書体の指定など）も1行残します。値はこのリポジトリに書きません。
3. 元の書体と OFL.txt を、公開設定の `resourceOrigins` にある素材の置き場に置きます。置いた後、公開 URL の中身の sha256 が手元と一致することを確かめます。
4. `niho-edit --studio ... styles read` で版を読み、`styles edit` で `fonts` に family ごとの面を1つ足します（`{ family, sources: [], weight, style, display, subsetFrom: { url, sha256 } }`。weight・style・display は同じ family の分割版に合わせます）。その後、`publish --site` を1回流します。
5. 公開の後ろで作られたことを確かめます。D1 の `managed_font_subsets` に family ごとの行があり、`managed_font_subset_builds.last_error` が空であること。書体 CSS（`/_niho/fonts.css`）の後ろにサブセットの面があること。代表のページ（トップと記事）で、PC・スマホの表示が前と同じで、字の欠け・豆腐が無いこと。

切り戻し: `styles edit` で `subsetFrom` の面を外し、`publish --site` を流します。次の作り直しでサブセットの行が外れ、分割版だけの表示に戻ります。元の書体の差し替え（版を上げる）は、新しいファイルを置いて `subsetFrom` の URL と sha256 を変え、`publish --site` を流します。

### アイコンの書体

合字で描く Material Icons や Font Awesome は、書体全体（3書体で約400KB）を読むと最初の画面の表示を遅らせます。`fonts` には、サイトで使う字だけに絞った書体（数KB）を登録します。

1. `niho-edit --studio ... pull <dir>` でサイトを書き出す。
2. `npm i --no-save subset-font@2.9.0` のあと、`node scripts/subset-icon-fonts.mjs <dir> <出力 dir> --family "Material Icons" --family "Font Awesome 6 Brands" --family "Font Awesome 6 Free"` を実行する。ページと共通の枠の文書から、その書体で描く字（合字の名前・1字）を集め、`fonts` の元の書体（woff2）を絞る。絞った書体で全部の字が元と同じ形になることを確かめ、`<sha256 先頭16桁>-<元の名前>-subset.woff2` と、URL を差し替えた `fonts.json` を書き出す。
3. 書き出した woff2 を、元の書体と同じ版付きの置き場（中身が変わらない URL。`resourceOrigins` の範囲）に上げ、`fonts.json` を `styles edit` の `{ type: "fonts" }` で保存し、サイトを公開する（`publish`）。

アイコンの字を増やしたときは、同じ手順で作り直します。絞った書体に無い字は表示されないため、作り直すまで新しいアイコンは出ません。
