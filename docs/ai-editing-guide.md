# AI による Studio 内サイトの編集

AI は Studio の下書きを編集し、保存内容と公開範囲を確かめてから公開します。公開 HTML を直接編集しません。Studio が正本で、GUI と `niho-edit --studio` は同じデータと API を使います。

## 接続

Node.js 22 以上と Studio への認証が必要です。ローカルの `niho-edit --studio` は、明示的な認証情報がなければ `cloudflared` の保存済みAccess tokenを再利用し、対話端末でtokenがない場合はログインを開始します。Access の短期 token を明示する場合は `NIHO_EDIT_TOKEN`、サービス認証は対になる `CF_ACCESS_CLIENT_ID` と `CF_ACCESS_CLIENT_SECRET` を環境から渡します。認証情報をコマンド引数、編集ファイル、Issue、ログへ書かないでください。CIなどの無人実行には、人のcacheでなく対象siteに限定したService Tokenを使います。

コマンドには Studio の origin と対象 site ID を指定します。

```sh
niho-edit --studio --origin https://studio.example --site site-id discover
```

## 標準の手順

サイトをファイルとして取り出し、直して、手元で確かめ、保存してから公開します。

```sh
niho-edit --studio --origin https://studio.example --site site-id pull ./site
# ./site のファイルを直す（pages/・cms/・site/）
niho-edit --studio --origin https://studio.example --site site-id check ./site --html ./preview
niho-edit --studio --origin https://studio.example --site site-id push ./site
```

- ファイルの形・state・終了コードは [Studio CLI の契約](studio-cli.md#ファイル同期pullcheckpush) にあります。`.niho/` は CLI のものなので編集しません。版や操作 ID を自分で扱う必要はありません。
- `check` はサーバーに問い合わせず、変わったファイルを検証します。errors を直してから `push` します。`--html` の出力は本文の参考描画で、head・CMS・埋め込みは公開時に描かれます。
- `push` は変わったファイルを下書きに保存します。保存後は [公開する](#公開する) の手順で公開します。
- 新しいページは `page-change`、新しい CMS 項目は `cms-create` で作ってから `pull` し直します。ファイルを足しただけでは作られません。
- ページに紐づく CMS binding はファイルに含めません。変更は `apply --cms-bindings` を使います。

### 競合したとき

`push` や `pull` が競合を報告したら、そのファイルは保存・上書きされません。他の人の変更を確かめ、自分の変更をやり直します。

1. 自分の変更を控えます（差分やコピー）。
2. 競合したファイルを消して `pull` し直し、サーバーの最新を取ります。
3. 控えた変更をもう一度入れ、`check`・`push` します。

他のファイルの保存は続くので、競合したファイル以外は保存済みです。

## 一部だけ読む・直す

大きなページの一部だけを見る、または直すときは、次の補助を使います。まず `pages-catalog` で対象ページを確認します。ページ全体が必要なときは `read` で文書と版を読み、狭い変更では `outline`・`find`・`get` で対象箇所だけ確認します。

```sh
niho-edit --studio --origin https://studio.example --site site-id pages-catalog
niho-edit --studio --origin https://studio.example --site site-id outline home --locale ja --depth 2
```

文章や属性など一部の変更は、`apply` に必要な操作だけを渡します。直前に読んだ版を指定し、サーバー側の版照合を通します。

```sh
niho-edit --studio --origin https://studio.example --site site-id apply home --locale ja \
  --ops edits.json --expected-version '<read-version>' --operation-id '<uuid-v4>'
```

保存後は応答の版と差分を確かめ、Studio のプレビューで表示を確認します。ファイルにない操作（`site-seo-*`、`site-public-*`、`site-redirects-*`、`styles` の rename など）も、専用の操作で行えます。版が競合したら最新を読み直し、意図した変更だけを適用し直します。古い文書をそのまま保存して上書きしないでください。

## 公開する

公開の入口は、GUI と同じく2つです。

- **サイトの公開**（`publish`）では、ページと言語・共通変更を選んで公開できます。選択ファイルを省略すると、サイトの未公開の変更（ページの本文・URL・公開範囲、共通スタイル、SEO・公開許可、転送、ドメインに合わせた HTML）をまとめて公開します。`changes` は他の編集者の下書きも含む全件を返します。
- **CMS 項目の公開**（[`cms-publish`](studio-cli.md#studio-native-cms)）: 項目ごとに公開します。日本語と、英語の訳がそろっていれば英語も1回で公開します（英語が無ければ日本語だけを公開し、理由を `warnings` で返す）。英語だけの公開と予約公開はありません。サイトの公開には含まれません。公開はその要求の中で完了します。

```sh
niho-edit --studio --origin https://studio.example --site site-id changes
# selection.json は公開するページと言語、共通変更の ID を指定する
niho-edit --studio --origin https://studio.example --site site-id publish-preview --selection selection.json --expected-version '<changes-version>'
niho-edit --studio --origin https://studio.example --site site-id publish --selection selection.json --expected-version '<changes-version>'
# 全変更を公開する
niho-edit --studio --origin https://studio.example --site site-id publish
```

選択ファイルは次の形です。この例は日本語の会社案内ページを選びます。ページ固有の本文・SEO・URL・公開範囲が対象になります。

```json
{
  "pages": [{ "pageId": "about", "locale": "ja" }],
  "shared": []
}
```

`shared` に指定できる ID は `changes` が返す `public-policy`・`public-domain`・`site-styles`・`redirects`・`cms-schema` です。共通変更を選ぶと公開中の他ページにも反映します。選択に含めたページ・共通変更の下書きと、ほかのページ・CMS の公開版から次の公開内容を組み立てます。`publish-preview` が返した確認 URL を本番 URL と見比べてから、同じ選択と版で `publish` します。プレビュー中のリンクも今回の公開内容を参照します。確認後に版が変わればプレビューの作り直しと変更一覧の再確認が必要です。

`push`・`apply`・`save`・`page-change`・`styles edit`・`site-seo-save`・`site-redirects-save` はすべて下書きへの保存で、公開ページは `publish` まで変わりません。公開中のページの URL を `page-change` で変えると、公開中の URL からの転送が転送一覧（下書き）に足され、`publish` で 301 になります。独自ドメイン（`site-public-save` の domain）はすぐ効き、canonical などの HTML は次の `publish` で変わります。`publish` は変更が無くても実行でき、全 URL を確かめます（入力が同じ URL は描きません）。

公開後の履歴と復元は次のとおりです。サイト全体を戻す場合は履歴の release ID を使います。ページの版は `restore` で下書きに戻し、`publish` で公開します。

```sh
niho-edit --studio --origin https://studio.example --site site-id site-history
niho-edit --studio --origin https://studio.example --site site-id rollback '<release-id>'
niho-edit --studio --origin https://studio.example --site site-id history home --locale ja
niho-edit --studio --origin https://studio.example --site site-id restore home '<revision>' --locale ja --expected-version '<current-version>'
niho-edit --studio --origin https://studio.example --site site-id publish
```

公開応答の URL・警告・処理時間を記録し、公開サイトの表示を確認します。通信が切れた場合は、新しい公開を始める前に履歴と現在の版を読み、結果が反映済みか確かめます。

## 旧ホストの手順

鎌倉の切り替えが終わるまでは旧ホスト経路も残っています。その経路は `--studio` を付けない既存の `apply`・`release-plan`・`release` を使います。これは移行期間だけの手順で、Studio 内サイトの標準手順とは分けて扱います。切り替え後は外部ホスト向けの経路を #492 で撤去します。

詳細な引数と JSON 形式は [Studio CLI の契約](studio-cli.md) を参照してください。
