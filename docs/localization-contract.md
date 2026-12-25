# 多言語化コア契約

`@niho/web/localization` はReactに依存しない翻訳下書き契約です。認証、永続化、翻訳provider呼出し、公開snapshot、route/SEO manifest、エディターUIは含みません。

## 設定と言語

`parseSiteLocalizationConfig(input)` は未知fieldを拒否し、入力を参照しない値を返します。`sourceLocale` は必須です。サイト名や `defaultLocale` から推測しません。`defaultLocale` はURLの既定言語、`sourceLocale` は翻訳方向なので別のfieldです。

```ts
import {
  collectLocalizationUnits,
  createLocalizationOverlay,
  documentLocaleFor,
  parseSiteLocalizationConfig
} from "@niho/web/localization";

const kamakura = parseSiteLocalizationConfig({
  schemaVersion: 1,
  siteId: "kamakura",
  sourceLocale: "ja",
  defaultLocale: "ja",
  enabledLocales: ["ja", "en"],
  documentLocales: { ja: "ja-JP", en: "en" },
  glossaryVersion: "kamakura-2026-10",
  contextVersion: "site-copy-v1"
});

const experience = parseSiteLocalizationConfig({
  schemaVersion: 1,
  siteId: "experience",
  sourceLocale: "en",
  defaultLocale: "en",
  enabledLocales: ["en", "ja"],
  documentLocales: { ja: "ja", en: "en-US" },
  glossaryVersion: "experience-2026-10",
  contextVersion: "site-copy-v1"
});

documentLocaleFor(kamakura, "ja"); // "ja-JP"
documentLocaleFor(experience, "en"); // "en-US"
```

`localizationLocaleFor(config, documentLocale)` は逆方向の明示mappingです。mappingにない `en-US` 等を近い言語として推測しません。
`documentLocales.ja` は `ja` / `ja-*`、`documentLocales.en` は `en` / `en-*` の言語familyに限ります。対応を逆にした設定や無関係な言語は拒否します。

## 抽出と安定ID

`collectLocalizationUnits(config, sourceDocument, targetLocale, options)` は、まず既存の `parsePageDocument` / `parseComponentLibrary` で入力を検証し、次を返します。

- `page.title`、description、OG画像alt
- ID付きelementの単一text、alt、`aria-label`、title
- ID付きparagraph等をanchorにしたinline rich text
- 共通component定義の内容（配置数にかかわらず定義ごとに1単位）
- instanceが明示的に持つ、component schemaで `text` / `alt` と宣言されたoverride
- host schemaで明示的に許可したblockのstring prop
- 任意の言語別画像に使う、手動専用のasset override

unit IDはelement/component IDとfieldから作ります。childrenの配列位置や表示文字列は使いません。IDを保った移動では同じ単位、別IDへの置換では別単位になります。削除済み単位のoverlay entryは別単位へ移さず `obsolete` として報告します。

```ts
const extraction = {
  components: parsedComponentLibrary,
  blocks: {
    Booking: { props: {
      heading: { type: "string", maxLength: 80 },
      href: { type: "url" },
      productId: { type: "string" }
    } }
  },
  blockLocalization: {
    Booking: { props: ["heading"] }
  }
};

const jaToEn = await collectLocalizationUnits(kamakura, japaneseDocument, "en", extraction);
const enToJa = await collectLocalizationUnits(experience, englishDocument, "ja", extraction);
const overlay = createLocalizationOverlay(jaToEn);
```

上の例でproviderへ渡せるblock値は `heading` だけです。`href`、`productId`、未宣言のstring、任意propsは抽出しません。componentの `href` / `src` propも自動翻訳対象にしません。リンク変更はこの契約とは別の、hostによる手動・検証済み操作です。

## Rich text

単一の `TextNode` にIDがないため、それ自体を単位にしません。親のID付きelementをanchorにします。単一textはstring、複数のinline断片はHTMLではなく次のJSON treeになります。

```ts
const translated = {
  kind: "rich-text",
  children: [
    { type: "element", id: "detailsLink", tag: "a", children: [
      { type: "text", text: "Learn more" }
    ] },
    { type: "text", text: " about " },
    { type: "element", id: "important", tag: "strong", children: [
      { type: "text", text: "living by the sea" }
    ] }
  ]
};
```

安全なinline markは `a / strong / em / b / i / small / span / br` です。target言語の語順に合わせて同じ保護elementを並べ替えられますが、element ID・tag・個数を追加、削除、変更できません。深さは48段までで、markを介した場合もanchorの入れ子を拒否します。`href` やattrsはprovider表現に含まず、元documentから復元します。リンクIDとリンク先はfingerprintへ結び付けます。

paragraph内に安全に表現できないinstance等がある場合、短いtext leafへ分割せず `UNSUPPORTED_RICH_TEXT` を返します。ID付き親がない直接textは `UNANCHORED_TEXT` です。`issues` が残る限りcompletenessはfalseなので、hostは正規化するか対応範囲を明示的に増やす必要があります。

## Fingerprint

各unitの `sourceFingerprint` はWeb CryptoのSHA-256で作ります。source value、保護link参照、site/unit identity（page unitではpageId、共通componentではcomponent owner）、ja↔enの方向、文脈、glossary/context versionをcanonical JSONとして結び付けます。childrenの配列位置、revision、style、tokenは含めません。

fingerprintは変更検知・非同期結果の照合用です。認証、署名、改ざん防止の代わりではありません。hostは別途Project/Site権限を検証します。

## Candidate、手編集、（旧い）確認

overlayはページ・翻訳方向・楽観versionにscopeされます。provider結果は次のenvelopeで `acceptTranslationResult` に渡します。

```ts
const result = {
  schemaVersion: 1,
  resultId: "job_42",
  siteId: jaToEn.siteId,
  pageId: jaToEn.pageId,
  sourceLocale: "ja",
  targetLocale: "en",
  baseVersion: overlay.version,
  values: jaToEn.units.filter((unit) => unit.translatable).map((unit) => ({
    unitId: unit.unitId,
    sourceFingerprint: unit.sourceFingerprint,
    value: providerOutput.get(unit.unitId)
  }))
};

const withCandidates = acceptTranslationResult(overlay, jaToEn, result);
```

受理時にsite/page/direction、現在のsource fingerprint、overlayの `baseVersion`、重複・未知unit、値の型・長さ、rich-text保護要素を検証します。生成結果内のURL、メールアドレス、数値（桁区切りの表記差を除く）も原文と一致しなければ拒否します。日本語の原文に限り、自然な英語で形が変わる数は同じ値として受け付けます（「12月」と December、「5万」と 50,000、「19時」と 7 p.m. や 19:00、「0円」と no / free、数の語や序数（twenty-one・two hundred のような2語以上の数は、まとまりで1つの値として読み、一部の語だけでは一致にしません）、「20代」〜「90代」と twenties〜nineties。年代の語は原文の1か所と訳の1語につき1回だけ数え、同じ値の人数などは別に照合します。「4拍子」と 4/4 time、「3分の2」と 2/3、「8割」と 80%、「令和7年」と 2025、「5/9」と May 9、「1/4」と a quarter、「6時半」と 6:30、「一時間半」と 1.5 hours、「2025年（令和7年）」と 2025、「78年頃」と 1978、「80年代」と 1980s、「3-4日」と three or four days、「1/25,000」と 1:25,000、「2〜3万円」と 20,000 to 30,000 yen、得意なものの意味の「18番」と signature、「コロナ」と COVID-19）。「①」は1つの数として読みます。漢数字（百五十・三千・二〇二五・十何年の「十」など）は、同じ値を訳に算用数字で書いてもよい数として読みます（原文の1か所につき1回）。漢数字の数は訳に出なくても拒否しません（「一緒」「三浦半島」のように数でない語があるためです）。原文に無い数、値や年代の違う数、言い換えの無い数の欠落は引き続き拒否します。固有名詞は推測で保護せずhost glossaryで管理します。同じ結果の再受理はversion不一致で拒否されます。URL・メールアドレス・数値が原文と合わない失敗は `ProtectedReferenceError`（`DocumentValidationError` の一種）で、訳にだけある数・番号を `addedNumbers`、原文にあって訳に無い数・番号を `missingNumbers` に持ちます（URL・メールアドレスの食い違いはどちらも空）。訳を受理させる前に区切りごとに調べるときは `generatedReferenceMismatch(source, translated)` を使います（同じ2つの一覧を返し、合っていれば `null`）。

自動翻訳ジョブの結果は `applyAutomaticTranslationResult` で受け取ります。訳がない単位（翻訳案だけの単位を含む）と `AUTO` の単位は、確認の記録（`reviewedSourceFingerprint`）の有無にかかわらず、検証済みの新しい訳でdraftを置き換えます（置き換えた単位に確認の記録とcandidateは残りません）。`MANUAL` の単位は、確認の記録の有無にかかわらずdraftを残してcandidateを付けます。2026-11-12 に人が確認する工程を廃止したため、以前の「`AUTO` でも人が確認済みにした単位はdraftを残す」規則はやめました。明示的に翻訳案だけを作る操作には従来の `acceptTranslationResult` を使います。どちらも同じ検証と版比較を通ります。

どちらを、いつ呼ぶかはホストが決めます。保存のたびに呼ぶ（自動下書きを有効にする）か、最初の一括下書きと「翻訳案を作る」を押したときだけ呼ぶかを選べます。鎌倉は後者で運用します（2026-11-10、#171）。自動・手修正を問わず、今の原文に対応する訳（`draft` と `reviewed`）は翻訳済みで、人の確認なしに公開できます（2026-11-12）。ライブラリはこの運用を強制せず、公開の条件はホストが定めます。

draftには `editOrigin`（`AUTO` / `MANUAL`）と `draftSourceFingerprint` を保存します。原文が変わった単位のdraftは、手修正でも `review-needed` になります。画面では原文言語が日本語なら「日本語の方が新しい」、英語なら「English の方が新しい」と表示します。旧overlayに `draftSourceFingerprint` がない場合は、原文との対応を推測せず従来の状態判定を保ち、次の編集・候補採用時に記録します。

操作は分離されています。

```ts
const manuallyEdited = editLocalizedValue(withCandidates, jaToEn, {
  unitId: "page.title",
  value: "NIHOkamakura",
  expectedVersion: withCandidates.version
});

const candidate = manuallyEdited.entries.find((entry) => entry.unitId === "page.node.lead.richText")!.candidate!;
const adopted = adoptTranslationCandidate(manuallyEdited, jaToEn, {
  unitId: "page.node.lead.richText",
  expectedVersion: manuallyEdited.version,
  candidateVersion: candidate.version
});

const reviewed = reviewLocalizedValue(adopted, jaToEn, {
  unitId: "page.node.lead.richText",
  expectedVersion: adopted.version
});
```

- `editLocalizedValue`: draftだけを明示的に手編集し（`MANUAL`）、旧い確認の記録を外します。candidateは比較用に残します。
- `adoptTranslationCandidate`: 指定versionのcandidateをdraftへ採用し（`AUTO`）、旧い確認の記録を外します。採用したdraftはそのまま翻訳済みです。
- `reviewLocalizedValue`: 現在のdraftを現在のsource fingerprintに対して確認済み（`reviewed`）にする旧い操作です。画面からは呼びませんが、互換のため残します。記録は自動翻訳の上書き規則に影響しません。
- `localizationStatus`: `source / missing / draft / review-needed / reviewed` とcandidate、obsolete、issueの集計を返します。`draft` と `reviewed` はどちらも今の原文に対応する訳がある状態です。

原文変更後は `AUTO` のdraftを新しい結果で置換し、人が編集した（`MANUAL`）draftは保持して `review-needed` にします。英語原文の日本語draftを編集しても英語原文は変更しません。逆翻訳APIはありません。

## Materialization

`await materializeLocalizedPage(config, sourceDocument, collection, overlay, options)` は、現在のsource document・component library・configからunitを非同期で再抽出し、順序に依存せずcollection全体を照合してから、candidateではなくdraftだけを適用します。sourceの移動やstyle変更だけなら同じ安定unitとして扱い、本文、config context/glossary/direction、component内容、保護hrefが変わった古いcollectionや改変collectionは拒否します。pageId、node/component ID、構造（rich-text内の安全な語順変更を除く）、style、token、金額、在庫、予約ID、hrefはsourceを維持し、targetの明示的なPageDocument localeへ変えます。戻り値は既存parserで再検証済みです。

サイト共通スタイル（[契約](site-styles-contract.md)）を参照する原文は、draftのmaterialize/save検証時に `options.siteStyles` へ現在のdraftを渡して検証・再構成します。`collectLocalizationUnits` / `localizedValuesForDocument` / `materializeLocalizedPage` / `validateLocalizedDocumentSave` は原文と訳文に同じsnapshotを使い、訳文にも継承値を書き戻さずページ所有の定義だけを保ちます。省略すると、共通参照を持つ文書は従来どおり `unknown token` として拒否します。token と文字スタイルは翻訳単位ではありません。ページや翻訳overlayはstyle版を保持せず、公開描画はサイトの現在のpublished stylesを参照します。

画像asset unitは `required: false` / `translatable: false` です。overrideがなければsource assetを共有し、completenessを妨げません。差し替える場合は `editLocalizedValue` へ `{ kind: "asset", asset: { provider, id } }` を渡し、既存asset validatorを通します。provider URLは受け付けません。

```ts
const preview = await materializeLocalizedPage(kamakura, japaneseDocument, jaToEn, reviewed, extraction);
preview.document.locale; // "en"
preview.document.pageId === japaneseDocument.pageId; // true
preview.status.complete; // 全required unitがreviewedでissuesがなければtrue（旧い確認の基準のまま。翻訳済みかは missing・reviewNeeded・issues が 0 かで見る）
```

公開snapshotはこのcore overlayとは別です。hostは公開時点でページ、共通component、route/SEO manifestを同じreleaseへ固定し、過去の公開targetをdraft更新で置換しないでください。

## 公開API

- Config/mapping: `parseSiteLocalizationConfig`, `documentLocaleFor`, `localizationLocaleFor`
- Extraction/fingerprint: `collectLocalizationUnits`
- Persistence parsing/construction: `parseLocalizationOverlay`, `createLocalizationOverlay`
- Candidate/draft/review: `acceptTranslationResult`, `applyAutomaticTranslationResult`, `editLocalizedValue`, `adoptTranslationCandidate`, `reviewLocalizedValue`
- Output/status: `materializeLocalizedPage`, `localizationStatus`
- Reference check: `generatedReferenceMismatch`, `ProtectedReferenceError`

すべてのparserと操作は未知field・非plain object・上限超過を拒否し、新しいdetached valueを返します。
