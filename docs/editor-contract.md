# エディターのホスト契約

この文書は、React UI が認証済みホストと接続する境界だけを定めます。画面の概要は[編集画面の説明](editor-ui-contract.md)、HTTP の GUI / CLI 共通 wire 契約は[共通編集 API 契約](editing-api-contract.md)を参照してください。

## 責務の境界

PageEditor はホストから EditorAdapter を受け取るクライアントです。認証、認可、Project / Site scope、永続化、版比較、監査、公開、復元、外部データへの接続はホストが所有します。画面は secret や業務データへの直接アクセスを持ちません。

EditorAdapter は GUI 内の境界であり、CLI と GUI の共通 wire 契約ではありません。共通操作、入力・結果 schema、権限、安定 error code は editing-api-contract.md を正本にします。niho-edit と GUI はホストの同じ操作を呼びます。

## Adapter と capability

PageEditor に渡す必須メソッドと任意 capability の型は src/editor-types.ts の EditorAdapter が正本です。接続していない任意機能は UI に有効な入口として表示しません。site name による機能分岐を増やさず、登録済み capability と trusted registry で動作を決めます。

ホストは EditorAdapter の全メソッドを実装する必要はありません。必須の listSites、listPages、readDocument、saveDraft に、素材、翻訳、共通部品、CMS preview、site styles、page management、history 等の必要な capability を追加します。個別 capability のデータ形式と保存規則は、[素材契約](asset-contract.md)、[翻訳契約](localization-contract.md)、[共通部品契約](component-contract.md)、[ページ契約](page-contract.md)、[保存と履歴](save-history-contract.md)を参照してください。Studio-native は PageEditor の `publishControl` に右上の「公開」を渡します。公開画面では開いているページと言語を最初に選び、ほかのページ・共通変更も選べます。`publishControl` に渡す `target` は、開いている編集対象です。`changePageNow` は一覧またはページの版を使い、下書きに保存します。外部ホストの確認画面は `prepareRelease` / `release` と `preparePageChange` / `applyPageChange` の各ペアで接続します。

ホストがサイト設定をダッシュボードに用意する場合は `PageEditorProps.siteSettingsInDashboard` を指定できます。Studio 内サイトはこれを使います。キャンバスの要素を選ぶと要素の設定、背景を選ぶとページの設定が開きます。サイト全体の設定にはホストのダッシュボードを使います。省略したホストでは既存の編集対象の選択欄を使います。

ページの再読込を最適化する host は、任意の `readDocumentIfChanged(target, etag, signal)` を実装できます。変更が無い場合は同じ ETag の `not-modified` を返し、変わった場合は新しい snapshot と ETag を返します。PageEditor はページごとに未編集の session と ETag を一つだけ保持し、再訪時はその session を表示してから再検証します。変更のあった文書だけを再解析し、未保存の入力・編集は再検証結果で置き換えません。ページ本文の先読みはしません。

`createPageEditingApiClient().discover()` は成功した capability discovery を client インスタンス内で共有します。編集画面の一つの adapter を使うページ切替では、capabilities を再取得しません。失敗した discovery は次回呼出しで再試行できます。

## 入力・scope・版

外部入力はホストの信頼境界で厳密に検証します。HTTP 応答は client で一度だけ読み、未知のキーは無視します。Project / Site / resource scope はすべての書込み経路で再確認し、client の選択値だけを認可根拠にしません。

save は expectedVersion を使って原子的に比較します。古い版の保存は conflict とし、UI は手元の編集を保持します。自動上書き・自動 merge は行いません。operation ID の再送と操作単位保存の wire 契約は[共通編集 API 契約](editing-api-contract.md)を、保存・復元・競合の画面挙動は[保存と版履歴の契約](save-history-contract.md)を参照してください。

## 操作単位の保存

任意 capability の applyOperations を実装した host は未送信の文書操作を pages.apply へ送り、同じ operation ID・入力を使って再送します。競合時は正本と未送信操作を分けて保持し、クライアントだけで古い内容を上書きしません。wire schema・rebase 条件・error code は[共通編集 API 契約](editing-api-contract.md#操作カタログ)、画面での復旧は[保存と版履歴の契約](save-history-contract.md)を正とします。

## サイトスタイル

サイト共通 style の所有権、version、ページ上書き、削除時の参照切り離しは[サイト共通スタイル契約](site-styles-contract.md)を正とします。EditorAdapter は host が提供する capability の範囲で画面へ接続し、ページや component のデータへサイト設定を複製しません。

## 表示と信頼済みコード

PageDocument は検証済みデータであり、実行コードを含みません。描画する block、component とその設定 UI は trusted host が登録します。設定 UI が文書へ書けるのは、block contract に宣言された公開値だけです。表示領域の詳細は[block slots 契約](block-slot-contract.md)を参照してください。

`EditorBlockRegistry` の `settingsLabel` で設定タブの表示名を指定できます。`settingsSlot` に指定した表示領域は、ブロック本体を選ぶと自動で選択され、キャンバスで直接選んだ場合もその設定タブが開きます。汎用の「表示領域」一覧にはほかの表示領域が並び、指定領域の見た目はボックスなどのタブで編集できます。カスタム設定 UI では `slotStyle(slot)` から表示中の幅で有効な見た目を取得し、`apply(edits)` で公開値（`prop`）と宣言済みの表示領域の見た目（`slotStyle`）を一度の履歴操作として適用できます。

ホストが子 iframe で表示するブロックには、`EditorBlockRegistry` で `previewUsesFrameScripts: true` を指定できます。このブロックを含む編集・プレビューのキャンバスで、子 iframe が必要とするスクリプトの実行を sandbox で許可します。接続先と子 iframe 自体の sandbox はホスト側で指定します。
