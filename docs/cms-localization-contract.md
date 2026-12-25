# CMS 項目の多言語契約

`@niho/web/cms-v2` は CMS v2 の項目を翻訳する共通 core を提供します。認可、翻訳provider、永続化、revision採番、公開snapshotの配信はホストの責務です。固定ページの翻訳と同じく `src/localization.ts` の AUTO/MANUAL 保護規則を使い、CMS の collection/item/field identity を足します。

## Identity と単位

項目の identity は `siteId`、`collectionId`、`itemId`、`sourceLocale`、`targetLocale` です。各翻訳単位はこの identity に不変の `fieldId` を加えます。表示名や変更可能な `key` は identity に使いません。`cmsLocalizationItemKey(collectionId, itemId)` は workspace と `niho-edit` で共有する item key を作り、field IDをbase64urlで符号化した `cms.field.<encodedFieldId>` を操作単位IDに使います。CMSが許可するfield ID全体を共通coreの単位ID制約内で衝突なく扱えます。locale は identity に明示し、`ja-JP` / `en-US` などの表記を保持します。現在の共通 translation core が扱う言語 family は日本語と英語です。generic localization core 内の page/site scope は派生IDで分離し、CMS の正本 identity は overlay に保持します。

`collectCmsLocalizationUnits(schema, sourceItem, targetLocale)` は現在の schema と source revision を検証し、`text`、`longText`、`url`、`slug` の値を翻訳単位にします。空値と非テキスト値はそのまま残ります。`richText` は安全な parser をホストから受け取ったとき、または host が `richText: "html-source"` を指定したときに単位にします。`html-source` は 100,000 文字までの本文 HTML をそのまま `text` の単位にし、訳も HTML の文字列です。公開の安全性は host の公開時の変換が確保します（NIHO Web Studio はこの指定を使います）。parser を使う場合、parser は翻訳用の構造と無害化済み原文 HTML を返します。fingerprint は構造化した文章、原文 HTML、無害化済みHTMLを含みます。serializer は無害化済み原文 HTML を受け取るため、リンク先など翻訳対象外の属性を保ちながら再度 sanitizer を通せます。parser/serializer は許可タグと属性をホストで担保します。画像、参照、選択肢、日時は自動翻訳へ渡しません。

`gallery` は画像ではなく**説明（caption）を1行ごとの単位**にします。説明が空の行と画像の無い行は単位にしません。Studio で足した行は `id` が空なので、単位は行の位置や `id` ではなく画像に結び付けます。単位IDは `cms.field.<encodedFieldId>.<captionKey>` で、`captionKey` は画像の参照（または URL）から作り、同じギャラリーに同じ画像が2回以上あれば何回目かを足します。行を並べ替え・追加・削除しても訳は同じ画像に付いたままで、説明を直した単位だけが `review-needed` になります。画像を差し替えた行は新しい単位です。ラベルは「欄の名前（N 件目の説明欄の名前）」で、文字数の上限は `captionMaxLength` です。`editCmsLocalizedValue`・`reviewCmsLocalizedValue`・自動翻訳結果の値で gallery の単位を指すときは、`fieldId` に `captionKey` を添えます。取り込み（site import）は説明の訳を受け取らず、ほかの訳の無い欄と同じく原文を確認済みの訳にします。

各単位の `sourceFingerprint` は identity、schema revision、原文を結び付けます。原文・定義が変わった古い結果は適用されません。ホストは CMS の翻訳項目画面と `niho-edit localization-*` の双方で、同じ `itemKey`、fieldId由来の `unitId`、locale pair、revision付きoverlay APIを使います。

## Overlay と翻訳

`createCmsLocalizationOverlay` / `parseCmsLocalizationOverlay` は site、項目、locale pair、overlay version を固定します。`editCmsLocalizedValue` は期待 version による CAS 用入力を受け取り、人が編集した値を MANUAL として保存します。`applyAutomaticCmsTranslationResult` は provider の結果を現在の source fingerprint と照合し、MANUAL の訳を置き換えず、自動訳を候補に保存します。URL、メール、数値などの保護規則と rich-text の構造検査は共通 core が適用します。

`cmsLocalizationStatus` は各 field の missing / draft / review-needed / reviewed 状態を返します。安全な parser が渡されていない rich-text field は missing と issue の両方に数え、項目を complete と誤認しません。翻訳の対象外フィールドは状態集計に入りません。自動翻訳 provider、actor、CAS保存、操作重複排除はホストが実装します。

## Target locale 項目

`materializeCmsLocalizedItem` は source revision から target locale の新しい `CmsItemRevision` を組み立て、現在の schema でもう一度値を検証します。ホストが revision ID を渡します。`fallback: "source"` は未訳 field の原文を残し、不足 field ID を返します。`fallback: "omit"` は翻訳可能な field が空または不足した項目を公開候補から除外します。この値は実行時にも厳密に検証し、未知の方針は拒否します。どちらの方針で snapshot を作るかは Site の公開ポリシーに固定してください。

この関数は immutable revision の材料を作るだけです。source/target locale の一覧管理、翻訳保存、previewの分離、locale別の公開snapshotは利用側が管理し、[CMS v2契約](cms-v2-contract.md) および [公開素材契約](asset-contract.md) と組み合わせます。翻訳済み項目だけを CMS v1 の更新APIに書き戻す使い方はしません。

## Studio-native の自動翻訳

Studio 内サイトの CMS 項目は、日本語を公開した後に英語を自動で訳して公開します（2026-12-08、[#909](https://github.com/niho-life/niho-web/issues/909)）。翻訳器は Claude API（`claude-opus-5-6`、Worker secret `ANTHROPIC_API_KEY`）で、キーの無い Studio は予約も画面の操作も出さず、訳は手で入れます。

- **日本語の公開は翻訳を待ちません**。公開の成否は翻訳器と無関係です。訳がそろっていれば、これまでどおり同じ公開で英語も出します。
- 公開の後、英語に直すところ（訳が無い・原文が変わった単位）があり、項目の「英語も自動で訳して公開する」がオン（既定）なら予約します。設定は `cms.publish-now` の `translate` で変え、項目ごとに残ります。
- 項目は、全文を読んで訳せるように1回の要求で訳します（6,000 字・120 区切りまで。1分ほど）。それより長い項目と、一部の区切りだけの訳し直しでは、要求に入らない残りの原文と、区切りの入る場所を参考に添えます。日本語は主語を省くため、文脈が無いと、誰の話かを取り違えます。
- 名前の英語は、サイトで公開中の表記に合わせます。両方の言語で公開中の、ほかの項目の1行の欄（名前・主催者名など）のうち、訳す項目の原文に出てくるものを、原文と英語の組で要求に添えます。当たった項目のほかの欄（主催者名・紹介文など）も、名字だけで出てくる人や紹介文の中の人名の表記を知るために添えます（6,000字まで）。複数行の欄が無いコレクション（タグなどの分類）は使いません。登録の無い名前の読みは推測なので、公開後に確かめてください。
- 2回以上の要求に分けて同時に訳す項目は、先に1回、項目に出てくる名前の英語を決めてから、すべての要求に渡します。訳し直しでも同じ表記を使います。
- 訳に付いた Markdown の強調（`*題名*`）は外します。原文にもともとある `*` は残します。
- 引用（`blockquote`）のある本文は、区切りごとに書き手の文（`writer`）か引用した人の言葉（`speaker`）かを渡し、人称を保ちます。引用の英訳が he・she だけで I・we が無いときは、その区切りだけを1回訳し直します。
- 訳は区切りの番号と原文の書き出しを一緒に返させ、照合します。返らなかった区切りと、隣の段落とずれた区切りだけを2回まで頼み直し、それでもそろわなければ失敗にします。
- 太字・リンクなどの印が訳から抜けた文は、文のまま1回訳し直し、それでも抜ければ文字ごとに訳してつなぎます。日本語に無い語の間の空白は、英語の印の境目に補います。
- 予約は毎分の処理が訳します。`url`・`slug` は原文のまま、本文の HTML は文字と画像の `alt` だけを差し替え、タグ・属性・URL・埋め込みは変えません。上書きは共通の規則（AUTO は置き換え、MANUAL は残して翻訳案）です。文字数の上限を超える訳は切り詰めず、失敗にします。
- 訳の URL・メールアドレス・数は原文と照合します（受け付ける形は[ローカライズ契約](localization-contract.md#candidate手編集旧い確認)。漢数字、「30代」の thirties、「3分の2」の 2/3 なども受け付けます）。まず区切り（段落）ごとに照合し、合わない区切りだけを、合わなかった数を伝えて1回訳し直します。訳がそろったら欄の全体でもう一度照合し、合わない欄は失敗にして、理由に合わなかった数を出します（例:「本文」: 訳の「105」が原文にありません）。数は3件まで、理由の全体は400字までです。URL・メールアドレスの食い違いは値を出しません。
- 全単位がそろい、予約した日本語の版がまだ公開中なら、英語を公開します。その間に日本語が再公開されていれば何も公開しません。**手で直した欄の日本語が変わった項目は、英語の画面で「翻訳案を使う」か「このままにする」を選んで公開するまで、英語は前の版のまま**です（失敗にはしません）。
- 失敗は60秒後・300秒後に再試行し、3回で失敗にします。公開中の英語は変えません。理由は英語の画面に出ます。API キーが使えないときとクレジットが足りないときは、そのことを理由に出します。別の翻訳器には切り替えません。
- 英語の画面の「今すぐ自動で訳す」（`cms.localization.items.translate`、`cms.edit`）は、要求の中で下書きの訳を作ります。公開はしません。ただし公開後の翻訳が失敗していた項目は再試行とみなし、公開の権限があれば英語も公開します。状態は `cms.localization.jobs.read`（`jobId` は item key）で読みます。
- 予約は項目ごとに1つで、公開を依頼した actor の権限を実行のときにもう一度確かめます。gallery の説明は複数行の文字として訳します。

## ホスト接続チェック

- Studio の翻訳 workspace と `niho-edit localization-*` が同じ collection/item/field ID と locale pair を読書きする。
- 原文 revision が変わった後の古い AUTO 結果を拒否し、MANUAL 値を候補で保護する。
- rich text を使う場合、ホスト sanitizer を通す parser と serializer の両方を渡すか、公開時に HTML を無害化する host だけが `html-source` を指定する。
- locale ごとの target revision と公開snapshotを不変に保存し、previewは公開配信から隔離する。
- fallbackの選択、404/route、asset、ETag、acknowledgementをホスト契約と実環境で確かめる。
